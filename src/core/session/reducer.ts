/**
 * Session state machine (ARCHITECTURE §5.1, §5.1.1 transition table). Pure:
 * `reduceSession(state, input, ctx) → {state, effects, error?}`. It never reads a
 * clock (ctx.now), never throws for bad input, and returns the state unchanged with
 * an error code for an invalid transition.
 *
 * Notifications are at-most-once: each one records its attempt time in
 * `notified.*` (DATA_MODEL v1.3) and is never emitted while that time is set, so a
 * restart between persist and effects can't show it twice (NFR-3, AC-02). The
 * break and continue entries are per occurrence: a new break, a break extension
 * (BR-3 reset) or a new absence auto-pause clears them.
 */
import type { Observation } from "../observation/types";
import { SEGMENT_CAP } from "../storage/limits";
import { HOSTLESS_REASONS } from "../storage/validate";
import type { ActiveSession, ActiveState, EndReason, Notified, Segment } from "../types";
import { type AttentionSignals, DEFAULT_SIGNALS, deriveAttention, isAbsent, withSignals } from "./attention";
import {
  closeDrift,
  type DriftContext,
  type DriftResult,
  type DriftThresholds,
  evaluateDrift,
  onTaskDrift,
} from "./drift";
import { parseEmpty, parseMinutes, parseNote, parseStartPayload } from "./draft";
import { alarmsFor, clearAllAlarms, notificationIds, presentation } from "./present";
import {
  AWAY_AUTO_PAUSE_MS,
  AWAY_GAP_MS,
  BREAK_PROMPT_DELAY_MS,
  endsAt,
  IDLE_AUTO_PAUSE_MS,
  LAST_SEEN_REFRESH_MS,
  LOCKED_AUTO_PAUSE_MS,
  MAX_TOTAL_MIN,
  MINUTE_MS,
  naturalEndAt,
  openPause,
  remainingMs,
  STALE_PAUSE_MS,
  TICK_PERIOD_MIN,
} from "./time";
import type {
  Effect,
  ErrorCode,
  ReduceContext,
  ReduceResult,
  SessionCommand,
  SessionInput,
  StartupInput,
} from "./types";

const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** An fb.sessionEnd alarm that fires this close to the end counts as "time up" (alarm rounding). */
export const ALARM_SLACK_MS = 1_000;

type Ctx = ReduceContext & { at: number };

const ok = (state: ActiveState | null, effects: Effect[], data?: Record<string, unknown>): ReduceResult => ({
  state,
  effects,
  ...(data !== undefined && { data }),
});

const fail = (state: ActiveState | null, error: ErrorCode, data?: Record<string, unknown>): ReduceResult => ({
  state,
  effects: [],
  error,
  ...(data !== undefined && { data }),
});

function withSession(st: ActiveState, patch: Partial<ActiveSession>, at: number): ActiveState {
  return { ...st, session: { ...st.session, ...patch }, lastSeenAt: at };
}

function omitSession(s: ActiveSession, ...keys: ("breakEndsAt" | "awaitingContinue" | "awaySince")[]): ActiveSession {
  const out = { ...s };
  for (const k of keys) delete out[k];
  return out;
}

function omitNotified(n: Notified, ...keys: (keyof Notified)[]): Notified {
  const out = { ...n };
  for (const k of keys) delete out[k];
  return out;
}

const onTask = onTaskDrift;

// ---- drift (DRIFT_SPEC §2, §3; the evaluator itself is ./drift.ts) ----

const thresholds = (ctx: Ctx): DriftThresholds => ({
  driftMs: ctx.driftThresholdSec * 1_000,
  recoveryMs: ctx.recoveryThresholdSec * 1_000,
});

/**
 * The context the accumulator is leaving: the open segment's class and reason with
 * the state's attention. Both are already on the state and neither is re-derived
 * from anything else (DRIFT_SPEC §2).
 */
function driftContext(st: ActiveState, attention = st.attention): DriftContext {
  const c = st.current;
  return c === undefined ? undefined : { class: c.class, reason: c.reason, attention };
}

/**
 * Applies one drift result: the phase, the two optional counters (§5) and the
 * recovery effect (§4). `announce: false` suppresses only the effect — the counter
 * still moves — which is what the session-end path needs: ENDING clears every
 * notification it has just shown, and the summary is the acknowledgement there.
 */
function withDrift(st: ActiveState, r: DriftResult, announce = true): { state: ActiveState; effects: Effect[] } {
  // Identity is preserved when the evaluation moved nothing, so "a tick that changes
  // nothing writes nothing" stays testable as `r.state === st`, not just as equal JSON.
  if (r.drift === st.drift && r.opened === 0 && !r.recovered) return { state: st, effects: [] };
  const state: ActiveState = {
    ...st,
    drift: r.drift,
    ...(r.opened > 0 && { driftEpisodes: (st.driftEpisodes ?? 0) + r.opened }),
    ...(r.recovered && { recoveries: (st.recoveries ?? 0) + 1 }),
  };
  const effects: Effect[] =
    announce && r.recovered && r.episodeId !== undefined
      ? [{ type: "ShowRecovery", sessionId: st.session.id, episodeId: r.episodeId }]
      : [];
  return { state, effects };
}

/** Pause, break, resume and session end: settle, then close the episode (§3). */
function closeEpisode(
  st: ActiveState,
  at: number,
  ctx: Ctx,
  announce = true,
): { state: ActiveState; effects: Effect[] } {
  return withDrift(st, closeDrift(st.drift, driftContext(st), at, thresholds(ctx), ctx.newId), announce);
}

function closeOpen(pauses: ActiveSession["pauses"], to: number): ActiveSession["pauses"] {
  return pauses.map((p) => (p.to === undefined ? { ...p, to: Math.max(p.from, to) } : p));
}

/** Badge, title and snapshot for the new state. */
function show(st: ActiveState | null, ctx: Ctx): Effect[] {
  return [...presentation(st, ctx.at, ctx.privateNotifications), { type: "PublishSnapshot" }];
}

// ---- ENDING (§5.1.1 last row) ----

function endingEffects(st: ActiveState, closeFx: readonly Effect[] = []): Effect[] {
  const s = st.session;
  const ending = s.ending ?? { endReason: "user_stop", endedAt: st.lastSeenAt };
  const ids = notificationIds(s.id);
  return [
    // DRIFT_SPEC §6: the open segment is closed at `endedAt` **before** the summary
    // reads the segments, or the final stretch of every session — what the user was
    // doing when the timer went off — is missing from its own summary. Effects run in
    // order, so the close is applied first.
    ...closeFx,
    { type: "BuildSummaryAndPurgeRaw", sessionId: s.id, endReason: ending.endReason, endedAt: ending.endedAt },
    ...clearAllAlarms(),
    { type: "ClearNotification", id: ids.start },
    { type: "ClearNotification", id: ids.continue },
    { type: "ClearNotification", id: ids.break },
    { type: "ClearNotification", id: ids.recovery },
    ...presentation(null, st.lastSeenAt, false),
    { type: "PublishSnapshot" },
  ];
}

/** Persists ENDING first (the engine writes state before effects), then summary + cleanup. */
function toEnding(
  st: ActiveState,
  reason: EndReason,
  endedAt: number,
  ctx: Ctx,
  /**
   * The last moment the browser was known to be running, passed only by the caller
   * that knows it was not (`expired_while_closed`). D-036 C2: that end time falls
   * *inside* the browser-closed gap, so closing the open row — or charging the
   * accumulator — at it would credit time with Chrome shut to whatever host was last
   * open. Every other path leaves it out: `lastSeenAt` is routinely up to a minute old
   * during an ordinary session, and using it there would lose the final stretch §6
   * exists to keep.
   */
  browserRunningUntil?: number,
): ReduceResult {
  const s = st.session;
  const at = Math.max(endedAt, s.startedAt);
  // Settle the accumulator at the transition's own time and close the episode (§3).
  // The recovery effect is suppressed: ENDING clears every fb.* notification in the
  // same input, so showing one here would be a flash and a race. The `recoveries`
  // counter still moves, and that is what the summary reads.
  const closeAt = browserRunningUntil === undefined ? at : Math.min(at, Math.max(browserRunningUntil, s.startedAt));
  const settled = closeEpisode(st, closeAt, ctx, false);
  // §6: the final open segment is closed at `endedAt`, the way the pause routes do it.
  const closed = closeCurrent(settled.state, closeAt);
  const session: ActiveSession = {
    ...s,
    state: "ENDING",
    pauses: closeOpen(s.pauses, at),
    ending: { endReason: reason, endedAt: at },
  };
  const next: ActiveState = { ...closed.state, session, lastSeenAt: ctx.at };
  // `settled.effects` is carried, and is empty by construction: the settle above runs
  // with `announce: false`, so a recovery that completes exactly as the session ends
  // moves the counter and shows nothing. Carrying it anyway keeps the suppression a
  // decision this function makes rather than one it happens to get away with.
  return ok(next, [...settled.effects, ...endingEffects(next, closed.effects)]);
}

/** "Any input with remainingMs = 0" (ACTIVE) and "any input with an open pause > 4 h" (PAUSED, ON_BREAK). */
function autoEnd(st: ActiveState, ctx: Ctx, expiredReason: EndReason = "time_up"): ReduceResult | null {
  const s = st.session;
  if (s.state === "ACTIVE" && remainingMs(s, ctx.at) === 0) {
    // `expired_while_closed` is the startup path's reason, and that path is the only
    // one that knows the browser was shut: there the boundary for the segment close
    // and for the accumulator is `lastSeenAt`, and `endedAt` everywhere else.
    return expiredReason === "expired_while_closed"
      ? toEnding(st, expiredReason, naturalEndAt(s, ctx.at), ctx, st.lastSeenAt)
      : toEnding(st, expiredReason, naturalEndAt(s, ctx.at), ctx);
  }
  if (s.state === "PAUSED" || s.state === "ON_BREAK") {
    // D-022: a break open for more than 4 h is stale too.
    const open = openPause(s);
    if (open !== undefined && ctx.at - open.from >= STALE_PAUSE_MS) return toEnding(st, "stale_pause", ctx.at, ctx);
  }
  return null;
}

// ---- shared transitions ----

/** PAUSED/ON_BREAK → ACTIVE on a user command: closes the pause and re-arms the ACTIVE alarms. */
function backToActive(st: ActiveState, ctx: Ctx, extra: Effect[]): ActiveState {
  const s = omitSession(st.session, "breakEndsAt", "awaitingContinue", "awaySince");
  // A user command means the user is here, and it came from an extension surface, so
  // the browser has focus: BOTH raw signals restart at "present" and attention derives
  // to ACTIVE_INPUT (D-022 "resuming resets attention"). A stale IDLE/LOCKED from
  // before the pause therefore can't auto-pause again at the next tick.
  // Resume is an evaluation path like any other (DRIFT_SPEC §3): settle at the
  // transition's own time, then close the episode. A paused session has no open
  // context, so nothing can accumulate here; routing it through the one evaluator is
  // what keeps "every path goes through one function" true rather than nearly true.
  const settled = closeEpisode(st, ctx.at, ctx);
  extra.push(...settled.effects);
  const next: ActiveState = {
    ...settled.state,
    session: { ...s, state: "ACTIVE", pauses: closeOpen(s.pauses, ctx.at) },
    lastSeenAt: ctx.at,
    ...DEFAULT_SIGNALS,
    attention: deriveAttention(DEFAULT_SIGNALS),
    attentionSince: ctx.at,
  };
  // ACTIVE_INPUT ends any absence run (v1.7).
  delete next.absentSince;
  extra.push(
    { type: "ScheduleAlarm", name: "fb.sessionEnd", when: endsAt(next.session, ctx.at) },
    { type: "ScheduleAlarm", name: "fb.tick", periodMin: TICK_PERIOD_MIN },
    { type: "ClearAlarm", name: "fb.stalePause" },
    { type: "ClearAlarm", name: "fb.breakEnd" },
    { type: "ClearAlarm", name: "fb.breakPrompt" },
  );
  return next;
}

/**
 * D-035: entering PAUSED or ON_BREAK closes the open segment and clears `current`.
 * Paused time is not attributable to a host, and a row spanning an absence is exactly
 * the wrong record to hand the summary. Returning to ACTIVE leaves `current` empty and
 * the shell resolves once (D-032 M5), so a new segment opens for whatever the user is
 * actually looking at now — which may not be where they were before the break.
 *
 * The close is emitted at the cap too: the held row is a real stored row, `closeSegment`
 * names its `seq`, and leaving it open across the absence is the record this rule exists
 * to prevent. `segSeq` is untouched — nothing is appended here.
 */
function closeCurrent(st: ActiveState, at: number): { state: ActiveState; effects: Effect[] } {
  const open = st.current;
  if (open === undefined) return { state: st, effects: [] };
  const next = { ...st };
  delete next.current;
  return {
    state: next,
    effects: [
      {
        type: "CloseSegment",
        sessionId: st.session.id,
        seq: open.segmentSeq,
        // The pause's own start, never before the segment opened. Callers pass a time
        // that is already clamped to now (`from` for a pause, `ctx.at` for a break).
        end: Math.max(open.since, at),
      },
    ],
  };
}

/** ACTIVE → PAUSED (manual pause or absence auto-pause). */
function toPaused(st: ActiveState, ctx: Ctx, from: number, kind: "pause" | "auto_absent"): ReduceResult {
  const s = st.session;
  const session: ActiveSession = {
    ...s,
    state: "PAUSED",
    pauses: [...s.pauses, { from, kind }],
    ...(kind === "auto_absent" && { awaitingContinue: true, awaySince: from }),
  };
  // §3: settle at the pause's own time, never at `now`, then close the episode.
  // Review M2: `announce: false`. A pause is either the user leaving deliberately or an
  // absence auto-pause whose `from` is already minutes old; in both cases a "welcome
  // back" is addressed to nobody. The episode is still closed and still counted.
  const settled = closeEpisode(st, from, ctx, false);
  const closed = closeCurrent(settled.state, from);
  const next: ActiveState = {
    ...closed.state,
    session,
    lastSeenAt: ctx.at,
    notified: kind === "auto_absent" ? omitNotified(st.notified, "continuePrompt") : st.notified,
  };
  return ok(next, [
    ...settled.effects,
    ...closed.effects,
    // An acknowledgement from before the pause is stale the moment the session pauses.
    { type: "ClearNotification", id: notificationIds(s.id).recovery },
    { type: "ClearAlarm", name: "fb.tick" },
    { type: "ClearAlarm", name: "fb.sessionEnd" },
    { type: "ScheduleAlarm", name: "fb.stalePause", when: from + STALE_PAUSE_MS },
    ...show(next, ctx),
  ]);
}

/**
 * LOCKED ≥ 10 min or IDLE ≥ 30 min → auto-pause, then the stale check.
 *
 * The clock is `absentSince` (v1.7, D-036 M2), the start of the current continuous
 * absence, **not** `attentionSince`: idle at T+1 and locked at T+26 is one absence of
 * 25 minutes, and reading `attentionSince` restarted the lock clock at T+26 and slid
 * the pause to T+36, banking ten minutes of established absence as session time.
 * Someone who locks a screen that has already been idle past the 10-minute mark is
 * therefore paused at once, which is right: the product already knew they were gone.
 */
function maybeAutoPause(st: ActiveState, ctx: Ctx): ReduceResult | null {
  if (st.session.state !== "ACTIVE") return null;
  const absentSince = st.absentSince;
  if (absentSince === undefined) return null;
  const away = ctx.at - absentSince;
  const hit =
    (st.attention === "LOCKED" && away >= LOCKED_AUTO_PAUSE_MS) ||
    (st.attention === "IDLE" && away >= IDLE_AUTO_PAUSE_MS);
  if (!hit) return null;
  // Never overlap an earlier pause (that would count the same time twice), and never
  // overlap the open segment either (D-036 N2): a title update or a prerender swap can
  // open a segment after the last real input, and the raw and session tiers must not
  // claim the same milliseconds. The auto-pause *timing* above still uses the
  // back-dated absence clock; only the interval's start is floored.
  const lastEnd = st.session.pauses.reduce((m, p) => Math.max(m, p.to ?? p.from), st.session.startedAt);
  const from = Math.min(ctx.at, Math.max(absentSince, lastEnd, st.current?.since ?? 0));
  const paused = toPaused(st, ctx, from, "auto_absent");
  if (paused.state === null) return paused;
  const stale = autoEnd(paused.state, ctx);
  return stale ?? paused;
}

function breakNotification(st: ActiveState, ctx: Ctx): Effect {
  const generic = ctx.privateNotifications;
  return {
    type: "ShowNotification",
    id: notificationIds(st.session.id).break,
    titleKey: "break.over.title",
    bodyKey: generic ? "break.over.body.generic" : "break.over.body",
    vars: generic ? {} : { task: st.session.taskLabel },
    generic,
  };
}

// ---- commands ----

function start(
  st: ActiveState | null,
  payload: unknown,
  ctx: Ctx,
  /**
   * D-035: the engine re-reads `chrome.idle` and window focus for `session.start` too,
   * because `onStateChanged` only fires on a TRANSITION — a session begun on a machine
   * that is ALREADY idle would otherwise report ACTIVE_INPUT until the next transition
   * or SW restart, and Day 12's summary would credit that time as focused. A failed
   * read falls back to DEFAULT_SIGNALS: it must never block starting a session.
   */
  signals: Partial<AttentionSignals> | undefined,
): ReduceResult {
  if (st !== null) return fail(st, "invalid_state", { activeSessionId: st.session.id });
  const parsed = parseStartPayload(payload, ctx.defaultMode);
  if (!parsed.ok) return fail(null, parsed.error);
  const id = ctx.newId();
  if (!ID.test(id)) return fail(null, "internal");
  const { config, plannedMin } = parsed.value;
  const at = ctx.at;
  const generic = ctx.privateNotifications;
  const start: AttentionSignals = {
    idleState: isIdleState(signals?.idleState) ? signals.idleState : DEFAULT_SIGNALS.idleState,
    browserFocused:
      typeof signals?.browserFocused === "boolean" ? signals.browserFocused : DEFAULT_SIGNALS.browserFocused,
  };
  const attention = deriveAttention(start);
  const next: ActiveState = {
    schemaVersion: 1,
    session: { ...config, id, state: "ACTIVE", startedAt: at, plannedMin, extensionsMin: 0, pauses: [] },
    lastSeenAt: at,
    ...start,
    attention,
    // A session begun on a machine that is already away starts its absence clock now,
    // so the 30-minute rule counts from the start (v1.7).
    ...(isAbsent(attention) && { absentSince: at }),
    attentionSince: at,
    awayMs: 0,
    notified: { start: at },
    drift: onTask(at),
    policy: { level: 0, deliveredAt: [], sessionCount: 0, repeatsByEpisode: {} },
    sessionOverrides: [],
    segSeq: 0,
  };
  return ok(
    next,
    [
      { type: "ScheduleAlarm", name: "fb.sessionEnd", when: endsAt(next.session, at) },
      { type: "ScheduleAlarm", name: "fb.tick", periodMin: TICK_PERIOD_MIN },
      startNotification(id, config.taskLabel, plannedMin, generic),
      ...show(next, ctx),
    ],
    { sessionId: id },
  );
}

function command(
  st: ActiveState | null,
  cmd: SessionCommand,
  ctx: Ctx,
  signals: Partial<AttentionSignals> | undefined,
): ReduceResult {
  if (cmd.type === "session.start") return start(st, cmd.payload, ctx, signals);
  const p = cmd.payload;
  // Payload shape first: a malformed message changes nothing (API_CONTRACTS §1).
  switch (cmd.type) {
    case "session.extend": {
      const m = parseMinutes(p, 5, 120);
      if (!m.ok) return fail(st, m.error);
      return extend(st, m.value, ctx);
    }
    case "break.start": {
      const m = parseMinutes(p, 1, 60);
      if (!m.ok) return fail(st, m.error);
      return breakStart(st, m.value, ctx);
    }
    case "break.extend": {
      const m = parseMinutes(p, 1, 15);
      if (!m.ok) return fail(st, m.error);
      return breakExtend(st, m.value, ctx);
    }
    case "session.updateNote": {
      const n = parseNote(p);
      if (!n.ok) return fail(st, n.error);
      if (st === null || st.session.state === "ENDING") return fail(st, "invalid_state");
      const auto = autoEnd(st, ctx);
      if (auto !== null) return auto;
      return ok(withSession(st, n.value, ctx.at), [{ type: "PublishSnapshot" }]);
    }
    default:
      if (!parseEmpty(p)) return fail(st, "invalid_message");
  }
  // Idempotent stop: nothing to stop is success (API_CONTRACTS §1 "idempotent where possible").
  if (st === null) return cmd.type === "session.stop" ? ok(null, []) : fail(null, "invalid_state");
  // ENDING: the session is already ending, so stop succeeds (the engine retries the
  // ending first, review F3); every other command is invalid.
  if (st.session.state === "ENDING") return cmd.type === "session.stop" ? ok(st, []) : fail(st, "invalid_state");
  const auto = autoEnd(st, ctx);
  if (auto !== null) return auto;
  const s = st.session;
  switch (cmd.type) {
    case "session.stop":
      return toEnding(st, "user_stop", ctx.at, ctx);
    case "session.pause":
      if (s.state === "PAUSED") return ok(st, []);
      if (s.state !== "ACTIVE") return fail(st, "invalid_state");
      return toPaused(st, ctx, ctx.at, "pause");
    case "session.resume": {
      if (s.state === "ACTIVE") return ok(st, []);
      if (s.state !== "PAUSED" || s.awaitingContinue === true) return fail(st, "invalid_state");
      const fx: Effect[] = [];
      const next = backToActive(st, ctx, fx);
      return ok(next, [...fx, ...show(next, ctx)]);
    }
    case "session.continue": {
      if (s.state === "ACTIVE") return ok(st, []);
      if (s.state !== "PAUSED" || s.awaitingContinue !== true) return fail(st, "invalid_state");
      const fx: Effect[] = [];
      const next = backToActive(st, ctx, fx);
      fx.push({ type: "ClearNotification", id: notificationIds(s.id).continue });
      return ok(next, [...fx, ...show(next, ctx)]);
    }
    case "break.end": {
      if (s.state === "ACTIVE") return ok(st, []);
      if (s.state !== "ON_BREAK") return fail(st, "invalid_state");
      const fx: Effect[] = [];
      const next = backToActive(st, ctx, fx);
      fx.push({ type: "ClearNotification", id: notificationIds(s.id).break });
      return ok(next, [...fx, ...show(next, ctx)]);
    }
    default:
      return fail(st, "internal");
  }
}

function extend(st: ActiveState | null, minutes: number, ctx: Ctx): ReduceResult {
  if (st === null || st.session.state === "ENDING") return fail(st, "invalid_state");
  const auto = autoEnd(st, ctx);
  if (auto !== null) return auto;
  const s = st.session;
  // D-022: over the 480-min cap → clamp and reply {cappedAt}.
  const room = Math.max(0, MAX_TOTAL_MIN - s.plannedMin - s.extensionsMin);
  const added = Math.min(minutes, room);
  if (added === 0) return ok(st, [], { cappedAt: endsAt(s, ctx.at) });
  const next = withSession(st, { extensionsMin: s.extensionsMin + added }, ctx.at);
  const fx: Effect[] = [];
  if (s.state === "ACTIVE")
    fx.push({ type: "ScheduleAlarm", name: "fb.sessionEnd", when: endsAt(next.session, ctx.at) });
  const data = added < minutes ? { cappedAt: endsAt(next.session, ctx.at) } : undefined;
  return ok(next, [...fx, ...show(next, ctx)], data);
}

function breakStart(st: ActiveState | null, minutes: number, ctx: Ctx): ReduceResult {
  if (st === null || st.session.state === "ENDING") return fail(st, "invalid_state");
  const auto = autoEnd(st, ctx);
  if (auto !== null) return auto;
  const s = st.session;
  if (s.state !== "ACTIVE") return fail(st, "invalid_state");
  // BR-2: the break can't outlast the session (its clock is stopped during the break).
  const breakEndsAt = Math.min(ctx.at + minutes * MINUTE_MS, ctx.at + remainingMs(s, ctx.at));
  // `announce: false` for the same reason as the pause route (review M2): a break is a
  // pause the user asked for, and greeting them as they leave is the bug, not the fix.
  // The review named the cleared notification for this route and `announce: false` for
  // the pause one; both belong on both, because the alternative orderings either flash
  // the notification or show it to someone who has just stepped away. Flagged as mine.
  const settled = closeEpisode(st, ctx.at, ctx, false);
  const closed = closeCurrent(settled.state, ctx.at);
  const next: ActiveState = {
    ...closed.state,
    session: { ...s, state: "ON_BREAK", pauses: [...s.pauses, { from: ctx.at, kind: "break" }], breakEndsAt },
    lastSeenAt: ctx.at,
    notified: omitNotified(st.notified, "breakOver", "breakRepeat"),
  };
  return ok(next, [
    ...settled.effects,
    ...closed.effects,
    { type: "ClearNotification", id: notificationIds(s.id).recovery },
    { type: "ScheduleAlarm", name: "fb.breakEnd", when: breakEndsAt },
    { type: "ScheduleAlarm", name: "fb.stalePause", when: ctx.at + STALE_PAUSE_MS },
    { type: "ClearAlarm", name: "fb.tick" },
    { type: "ClearAlarm", name: "fb.sessionEnd" },
    { type: "ClearAlarm", name: "fb.breakPrompt" },
    ...show(next, ctx),
  ]);
}

function breakExtend(st: ActiveState | null, minutes: number, ctx: Ctx): ReduceResult {
  if (st === null || st.session.state !== "ON_BREAK") return fail(st, "invalid_state");
  const auto = autoEnd(st, ctx);
  if (auto !== null) return auto;
  const s = st.session;
  // From the later of the old end and now, so "5 more minutes" after the prompt means 5 from now.
  const base = Math.max(s.breakEndsAt ?? ctx.at, ctx.at);
  const breakEndsAt = Math.min(base + minutes * MINUTE_MS, ctx.at + remainingMs(s, ctx.at));
  const next: ActiveState = {
    ...withSession(st, { breakEndsAt }, ctx.at),
    notified: omitNotified(st.notified, "breakOver", "breakRepeat"),
  };
  return ok(next, [
    { type: "ScheduleAlarm", name: "fb.breakEnd", when: breakEndsAt },
    { type: "ScheduleAlarm", name: "fb.stalePause", when: (openPause(s)?.from ?? ctx.at) + STALE_PAUSE_MS },
    { type: "ClearAlarm", name: "fb.breakPrompt" },
    { type: "ClearNotification", id: notificationIds(s.id).break },
    ...show(next, ctx),
  ]);
}

// ---- alarms, idle, tick ----

function alarm(st: ActiveState | null, name: string, ctx: Ctx): ReduceResult {
  if (!name.startsWith("fb.")) return ok(st, []);
  if (name === "fb.tick") return tick(st, ctx);
  if (st === null) return ok(null, clearAllAlarms());
  if (st.session.state === "ENDING") return ok(st, []);
  const s = st.session;
  const auto = autoEnd(st, ctx);
  if (auto !== null) return auto;
  switch (name) {
    case "fb.sessionEnd": {
      if (s.state !== "ACTIVE") return ok(st, [{ type: "ClearAlarm", name: "fb.sessionEnd" }]);
      const left = remainingMs(s, ctx.at);
      if (left <= ALARM_SLACK_MS) return toEnding(st, "time_up", naturalEndAt(s, ctx.at), ctx);
      // Fired early or stale (e.g. after an extend): re-arm.
      return ok(st, [{ type: "ScheduleAlarm", name: "fb.sessionEnd", when: endsAt(s, ctx.at) }]);
    }
    case "fb.stalePause": {
      if (s.state !== "PAUSED" && s.state !== "ON_BREAK")
        return ok(st, [{ type: "ClearAlarm", name: "fb.stalePause" }]);
      const open = openPause(s);
      return ok(st, [{ type: "ScheduleAlarm", name: "fb.stalePause", when: (open?.from ?? ctx.at) + STALE_PAUSE_MS }]);
    }
    case "fb.breakEnd": {
      if (s.state !== "ON_BREAK") return ok(st, [{ type: "ClearAlarm", name: "fb.breakEnd" }]);
      if (st.notified.breakOver !== undefined) return ok(st, []);
      const next: ActiveState = { ...st, lastSeenAt: ctx.at, notified: { ...st.notified, breakOver: ctx.at } };
      return ok(next, [
        breakNotification(st, ctx),
        { type: "ScheduleAlarm", name: "fb.breakPrompt", when: ctx.at + BREAK_PROMPT_DELAY_MS },
        { type: "PublishSnapshot" },
      ]);
    }
    case "fb.breakPrompt": {
      if (s.state !== "ON_BREAK") return ok(st, [{ type: "ClearAlarm", name: "fb.breakPrompt" }]);
      if (st.notified.breakOver === undefined || st.notified.breakRepeat !== undefined) return ok(st, []);
      const next: ActiveState = { ...st, lastSeenAt: ctx.at, notified: { ...st.notified, breakRepeat: ctx.at } };
      return ok(next, [breakNotification(st, ctx)]);
    }
    default:
      return ok(st, []);
  }
}

function tick(st: ActiveState | null, ctx: Ctx): ReduceResult {
  if (st === null) return ok(null, clearAllAlarms());
  if (st.session.state === "ENDING") return ok(st, []);
  const auto = autoEnd(st, ctx) ?? maybeAutoPause(st, ctx);
  if (auto !== null) return auto;
  if (st.session.state !== "ACTIVE") return ok(st, [{ type: "ClearAlarm", name: "fb.tick" }]);
  // DRIFT_SPEC §3: a threshold is crossed by a tick as often as by an observation, so
  // the tick re-evaluates with the context unchanged — the same function, the same
  // arguments on both sides. `evaluateDrift` keeps the state byte-identical when
  // nothing moved, so "a tick that changes nothing writes nothing" still holds.
  const here = driftContext(st);
  const d = withDrift(st, evaluateDrift(st.drift, here, here, ctx.at, thresholds(ctx), ctx.newId));
  // Nothing changed: no write, except a periodic lastSeenAt refresh (reconciliation needs it).
  const next = ctx.at - st.lastSeenAt >= LAST_SEEN_REFRESH_MS ? { ...d.state, lastSeenAt: ctx.at } : d.state;
  // D-061: a threshold crossed by a tick is as visible as one crossed by an observation,
  // so the tick publishes too. Before this, a drift that matured while the user was simply
  // reading one page changed nothing the user could see **anywhere**: `present.ts` badges
  // "ON" for every ACTIVE session and has no drift branch at all, so the badge was never
  // the half that worked (review defect 7 corrected the reason first recorded here). A
  // tick that moved nothing still writes nothing and publishes nothing — `d.state === st`
  // is that test.
  const visible: Effect[] = d.state === st ? [] : [{ type: "PublishSnapshot" }];
  return ok(next, [...d.effects, ...presentation(next, ctx.at, ctx.privateNotifications), ...visible]);
}

/** The input is untrusted at runtime, whatever its declared type says. */
function isIdleState(v: unknown): v is AttentionSignals["idleState"] {
  return v === "active" || v === "idle" || v === "locked";
}

/**
 * AC-19 (ATTENTION_SPEC §4): a derived-attention change closes the open segment and
 * opens a new one with the same `host`, `class` and `reason` and the **new**
 * attention, so idle, locked and unfocused time is reportable separately.
 *
 * Nothing is written when the session is not ACTIVE (a paused session records
 * nothing, OBSERVATION_SPEC §2.2) or when no segment is open; the change is still
 * stored, and the next observation opens its segment with the current value.
 *
 * At `SEGMENT_CAP - 1` the change is absorbed into the held row, exactly as an
 * observation is (D-032): `append` never overwrites an existing `[sessionId, seq]`,
 * so re-appending the held seq would be refused and the time lost altogether.
 */
function attentionSegment(
  prev: ActiveState,
  next: ActiveState,
  at: number,
  ctx: Ctx,
): { state: ActiveState; effects: Effect[] } {
  const open = prev.current;
  if (prev.session.state !== "ACTIVE" || open === undefined) return { state: next, effects: [] };
  const cap = ctx.segmentCap ?? SEGMENT_CAP;
  if (open.segmentSeq >= cap - 1) return { state: next, effects: [] };
  // The boundary never moves backwards past the open segment's start, and never past
  // now: a back-dated idle event must not open a segment before the previous one closed.
  const boundary = Math.max(open.since, Math.min(at, ctx.at));
  const seq = next.segSeq;
  const opened: Segment = {
    sessionId: prev.session.id,
    seq,
    start: boundary,
    class: open.class,
    reason: open.reason,
    attention: next.attention,
    ...(open.host !== undefined && { host: open.host }),
  };
  return {
    state: {
      ...next,
      segSeq: Math.min(seq + 1, cap - 1),
      current: { ...open, segmentSeq: seq, since: boundary },
    },
    effects: [
      { type: "CloseSegment", sessionId: prev.session.id, seq: open.segmentSeq, end: boundary },
      { type: "AppendSegment", segment: opened },
    ],
  };
}

/**
 * One raw-signal change (`idle` or `focus`), applied through the one derivation
 * helper. The auto-pause rules read the **derived** value, so an unfocused window
 * never counts toward the idle or locked clock (ATTENTION_SPEC §5).
 */
function signalChange(st: ActiveState, patch: Partial<AttentionSignals>, at: number, ctx: Ctx): ReduceResult {
  const applied = withSignals(st, patch, at);
  if (applied.state === st) return ok(st, []);
  const moved = applied.changed
    ? attentionSegment(st, applied.state, at, ctx)
    : { state: applied.state, effects: [] as Effect[] };
  // An attention change is an evaluation (DRIFT_SPEC §2): the interval that is ending
  // is charged by the **old** attention, and the context that begins carries the new
  // one. Suspended attention pauses both the drift and the recovery accumulator
  // (D-006, D-044), so walking away mid-recovery announces nothing.
  const d = withDrift(
    moved.state,
    evaluateDrift(
      st.drift,
      driftContext(st),
      driftContext(st, applied.state.attention),
      Math.min(at, ctx.at),
      thresholds(ctx),
      ctx.newId,
    ),
    // Review M2: the interval is charged honestly either way, but the *acknowledgement*
    // is for a person who is here. `at` is back-dated to the start of the idle run
    // (ATTENTION_SPEC), so a recovery can complete at a moment nine minutes old and be
    // "announced" to an empty chair — or worse, be waiting on screen as a greeting when
    // they come back to a session that has since auto-paused. Suppressed, not deferred:
    // the counter still moves, and Day 13's summary is where the episode is accounted for.
    !isAbsent(applied.state.attention),
  );
  const next: ActiveState = { ...d.state, lastSeenAt: ctx.at };
  const fx = [...moved.effects, ...d.effects];
  const paused = st.session.state === "ACTIVE" ? maybeAutoPause(next, ctx) : null;
  if (paused !== null) return { ...paused, effects: [...fx, ...paused.effects] };
  return ok(next, [...fx, { type: "PublishSnapshot" }]);
}

/** The event's own time, never before the session (or the last change) and never after now. */
function signalAt(st: ActiveState, raw: number, ctx: Ctx): number {
  if (!Number.isFinite(raw)) return ctx.at;
  return Math.min(ctx.at, Math.max(raw, st.session.startedAt, st.attentionSince));
}

function idle(st: ActiveState | null, input: { state: string; at: number }, ctx: Ctx): ReduceResult {
  if (st === null || st.session.state === "ENDING") return ok(st, []);
  if (!isIdleState(input.state)) return ok(st, []);
  const idleState = input.state;
  const auto0 = autoEnd(st, ctx);
  if (auto0 !== null) return auto0;
  const s = st.session;
  const at = signalAt(st, input.at, ctx);
  // ARCHITECTURE §5.1.1: the continue prompt is tied to the RAW idle signal going
  // "active", not to the derived value — a user who comes back to the machine with
  // Chrome in the background is exactly who the notification is for.
  if (s.state === "PAUSED" && s.awaitingContinue === true && idleState === "active") {
    const back: ActiveState = { ...withSignals(st, { idleState }, at).state, lastSeenAt: ctx.at };
    if (st.notified.continuePrompt !== undefined) return ok(back, [{ type: "PublishSnapshot" }]);
    const next: ActiveState = { ...back, notified: { ...st.notified, continuePrompt: ctx.at } };
    return ok(next, [continueNotification(s.id, ctx), { type: "PublishSnapshot" }]);
  }
  return signalChange(st, { idleState }, at, ctx);
}

/**
 * `windows.onFocusChanged`, already debounced by the shell (ATTENTION_SPEC §3.1): the
 * reducer stays a pure function of the events it is given, and `BROWSER_UNFOCUSED`
 * has no auto-pause rule of its own — the user is at the machine.
 */
function focus(st: ActiveState | null, input: { focused: boolean; at: number }, ctx: Ctx): ReduceResult {
  if (st === null || st.session.state === "ENDING") return ok(st, []);
  if (typeof input.focused !== "boolean") return ok(st, []);
  const auto0 = autoEnd(st, ctx);
  if (auto0 !== null) return auto0;
  return signalChange(st, { browserFocused: input.focused }, signalAt(st, input.at, ctx), ctx);
}

// ---- reconciliation (§4, §5.1.1 "Reconciliation (Day 07 scope)") ----

/**
 * ATTENTION_SPEC §2.1: startup reconciliation re-reads both raw signals, so a lock or
 * a focus change that happened while the worker was stopped is not missed. It is
 * applied **after** the gap and auto-pause decisions, which read the stored attention
 * (D-023's "no double counting" rule depends on the value as it was persisted).
 */
function startup(st: ActiveState | null, input: StartupInput, ctx: Ctx): ReduceResult {
  const result = startupInner(st, input, ctx);
  const state = result.state;
  if (state === null || result.error !== undefined || state.session.state === "ENDING") return result;
  const patch: Partial<AttentionSignals> = {
    ...(input.idleState !== undefined && { idleState: input.idleState }),
    ...(input.browserFocused !== undefined && { browserFocused: input.browserFocused }),
  };
  if (Object.keys(patch).length === 0) return result;
  const applied = signalChange(state, patch, ctx.at, ctx);
  const promptEffects = startupContinuePrompt(applied.state ?? state, input, ctx);
  if (applied.state === state && promptEffects.length === 0) return result;
  const prompted =
    promptEffects.length > 0 && applied.state !== null
      ? { ...applied.state, notified: { ...applied.state.notified, continuePrompt: ctx.at } }
      : applied.state;
  const published = result.effects.some((e) => e.type === "PublishSnapshot");
  const own = [...promptEffects, ...applied.effects];
  const extra = published ? own.filter((e) => e.type !== "PublishSnapshot") : own;
  const effects =
    published || extra.some((e) => e.type === "PublishSnapshot")
      ? extra
      : [...extra, { type: "PublishSnapshot" } as const];
  return { ...applied, state: prompted, effects: [...result.effects, ...effects] };
}

/**
 * D-036 N1: D-023's rule — the continue prompt follows the **raw** `active` signal —
 * applies to a startup re-read as well. `chrome.idle.onStateChanged` fires only on a
 * transition, so a PAUSED session that is still awaiting a continue when the SW wakes
 * on an already-active machine would otherwise wait for an event that never comes.
 */
function startupContinuePrompt(st: ActiveState | null, input: StartupInput, ctx: Ctx): Effect[] {
  if (st === null || input.idleState !== "active") return [];
  const s = st.session;
  if (s.state !== "PAUSED" || s.awaitingContinue !== true || st.notified.continuePrompt !== undefined) return [];
  return [continueNotification(s.id, ctx)];
}

function startupInner(st: ActiveState | null, input: StartupInput, ctx: Ctx): ReduceResult {
  if (input.corrupt === true) {
    // DATA_MODEL §8: an invalid session.active is ended as stale_pause with no summary.
    // There is no readable session, so there is nothing to summarise; the engine removes it.
    return ok(null, [{ type: "Diag", code: "E_ACTIVE_CORRUPT_ENDED" }, ...clearAllAlarms(), ...show(null, ctx)]);
  }
  if (input.safeMode === true && st !== null) {
    // DATA_MODEL §5: safe mode disables monitoring. A session found at boot is ended as
    // stale_pause with no summary (aggregates can't be written); the engine removes
    // session.active, and the start-up raw purge clears its segments.
    const ids = notificationIds(st.session.id);
    return ok(null, [
      { type: "Diag", code: "E_SAFE_MODE_SESSION_ENDED" },
      ...clearAllAlarms(),
      { type: "ClearNotification", id: ids.start },
      { type: "ClearNotification", id: ids.continue },
      { type: "ClearNotification", id: ids.break },
      ...show(null, ctx),
    ]);
  }
  if (st === null) {
    // Review F6: no session → no Focus Buddy notification may linger.
    const leftovers: Effect[] = (input.shownNotificationIds ?? [])
      .filter((id) => id.startsWith("fb."))
      .map((id) => ({ type: "ClearNotification", id }));
    return ok(null, [...clearAllAlarms(), ...leftovers, ...show(null, ctx)]);
  }
  if (st.session.state === "ENDING") {
    // §6 again, for the crash-recovery retry: `toEnding` already cleared `current`, so
    // this is a no-op for anything this build wrote. A record written by an earlier
    // build still holds its open row, and the summary is about to read the segments.
    const endedAt = st.session.ending?.endedAt ?? st.lastSeenAt;
    return ok(st, endingEffects(st, closeCurrent(st, endedAt).effects));
  }
  const s = st.session;
  const gap = ctx.at - st.lastSeenAt;
  // D-023 (review F4): with attention IDLE/LOCKED the gap is not added to awayMs; the
  // auto-pause from attentionSince covers it, so the same time is never counted twice.
  const attentive = st.attention === "ACTIVE_INPUT" || st.attention === "BROWSER_UNFOCUSED";
  const away = s.state === "ACTIVE" && attentive && gap > AWAY_GAP_MS;
  // D-022: the browser-closed gap counts as session time (BR-1) and goes into awayMs.
  // Expiry is checked with the gap included; only the part before the end is away time.
  const auto = autoEnd(st, ctx, "expired_while_closed");
  if (auto !== null) {
    if (!away || auto.state === null || auto.state.session.ending === undefined) return auto;
    const inSession = Math.max(0, auto.state.session.ending.endedAt - st.lastSeenAt);
    return { ...auto, state: { ...auto.state, awayMs: st.awayMs + inSession } };
  }
  if (s.state === "ACTIVE" && !attentive) {
    const paused = maybeAutoPause(st, ctx);
    if (paused !== null) {
      // Review N2: after a browser-closed gap ≥ 10 min the user is back (they restarted
      // Chrome), so the continue prompt is shown at this Startup, once, as in the
      // attentive branch.
      const p = paused.state;
      if (
        gap < AWAY_AUTO_PAUSE_MS ||
        p === null ||
        p.session.state !== "PAUSED" ||
        p.session.awaitingContinue !== true ||
        p.notified.continuePrompt !== undefined
      ) {
        return paused;
      }
      return {
        ...paused,
        state: { ...p, notified: { ...p.notified, continuePrompt: ctx.at } },
        effects: [...paused.effects, continueNotification(s.id, ctx)],
      };
    }
  }
  if (!away) return withStartRepeat(st, input, ctx);
  // ARCHITECTURE §4 step 6 (D-036 C2): the open segment is closed at **lastSeenAt**,
  // the last moment the browser was running. Closing it at `now` credited the whole
  // browser-closed gap to one host *and* counted it in `awayMs` — the same
  // milliseconds in two tiers. Both gap branches close it: the short-gap branch never
  // implemented step 6 at all.
  const closedAway = closeCurrent(st, st.lastSeenAt);
  // Attention restarts at now, so a later back-dated idle event can't reach into the gap.
  const withAway: ActiveState = {
    ...closedAway.state,
    awayMs: st.awayMs + gap,
    // The open context did not survive the gap (it was just closed) and absence is
    // never distraction (D-006), so the accumulator starts again rather than being
    // charged for time with the browser shut. Startup is the one evaluation path that
    // settles nothing: there is no context to charge the interval to.
    drift: onTask(ctx.at),
    lastSeenAt: ctx.at,
    ...DEFAULT_SIGNALS,
    attention: deriveAttention(DEFAULT_SIGNALS),
    attentionSince: ctx.at,
  };
  delete withAway.absentSince;
  if (gap < AWAY_AUTO_PAUSE_MS) {
    const short = withStartRepeat(withAway, input, ctx);
    return { ...short, effects: [...closedAway.effects, ...short.effects] };
  }
  // ≥ 10 min: auto-pause at now (D-016 anti-covert rule); the user is back, so the
  // continue prompt is shown once right away.
  const next: ActiveState = {
    ...withAway,
    session: {
      ...s,
      state: "PAUSED",
      pauses: [...s.pauses, { from: ctx.at, kind: "auto_absent" }],
      awaitingContinue: true,
      awaySince: st.lastSeenAt,
    },
    drift: onTask(ctx.at),
    notified: { ...st.notified, continuePrompt: ctx.at },
  };
  return ok(next, [
    ...closedAway.effects,
    ...alarmsFor(next, ctx.at),
    continueNotification(s.id, ctx),
    ...show(next, ctx),
  ]);
}

function continueNotification(sessionId: string, ctx: Ctx): Effect {
  return {
    type: "ShowNotification",
    id: notificationIds(sessionId).continue,
    titleKey: "continue.title",
    bodyKey: "continue.body",
    vars: {},
    generic: ctx.privateNotifications,
  };
}

/** Window after start in which a lost start notification is shown once more (AC-32). */
export const START_REPEAT_WINDOW_MS = 60_000;

/**
 * Re-creates alarms and presentation. Review F5 (AC-32): an ACTIVE session younger
 * than 60 s whose start notification isn't showing (a crash between persist and the
 * effect) gets it once more. `notified.start` moves to now, so it happens only once.
 */
function withStartRepeat(st: ActiveState, input: StartupInput, ctx: Ctx): ReduceResult {
  const s = st.session;
  const fx: Effect[] = [...alarmsFor(st, ctx.at)];
  let next = st;
  if (
    s.state === "ACTIVE" &&
    input.startShown === false &&
    ctx.at - s.startedAt <= START_REPEAT_WINDOW_MS &&
    st.notified.start === s.startedAt
  ) {
    next = { ...st, lastSeenAt: ctx.at, notified: { ...st.notified, start: ctx.at } };
    fx.push(startNotification(s.id, s.taskLabel, s.plannedMin, ctx.privateNotifications));
  }
  return ok(next, [...fx, ...show(next, ctx)]);
}

// ---- observation (OBSERVATION_SPEC §3.3) ----

/**
 * One context change of the focused window's active tab.
 *
 * The gate (§2.2) should already have stopped this when no ACTIVE session exists;
 * the state check below is the second line of defence, so a race can never record
 * activity for a paused, on-break, ending or absent session.
 *
 * Invariant 2 is enforced here, not only in the validator: a host is kept only when
 * the class is not EXCLUDED and the reason is not `excluded`, `internal` or
 * `ephemeral`. Nothing title-derived is written (D-028): `current` holds a tab id, a
 * host, a class and a time, and the dedup key stays in the shell's memory.
 */
function observation(st: ActiveState | null, obs: Observation, ctx: Ctx): ReduceResult {
  if (st === null) return ok(null, []);
  // ENDING, PAUSED and ON_BREAK record nothing (ARCHITECTURE §5.1.1).
  if (st.session.state !== "ACTIVE") return ok(st, []);
  const auto = autoEnd(st, ctx);
  if (auto !== null) return auto;
  const s = st.session;
  // CLASSIFIER_SPEC §3: the whole state, because step 4 reads `sessionOverrides`. Only
  // `class` and `reason` are taken: `confidence` is in-memory-only and never stored (§4).
  const { class: cls, reason } = ctx.classify(obs, st);
  const hostless = cls === "EXCLUDED" || HOSTLESS_REASONS.includes(reason) || obs.host === undefined;
  const host = hostless ? undefined : obs.host;
  // obs.at comes from the shell's clock; never move time backwards or past now.
  // m9: the floor is applied **last**, so a clock that reports a `now` earlier than the
  // open segment's start can never open the next segment before the previous one closed.
  // Review minor: the floor is the latest moment this observation can honestly belong
  // after — the session's start, the open segment's start, the last RELEVANT sighting
  // and the end of the last pause. Without the last two, a context change that was
  // queued before a pause could be timestamped inside it, and `lastRelevant.at` could
  // run backwards; neither is reachable through the live resolver today, which is why
  // this is robustness rather than a fix.
  const lastPauseEnd = s.pauses.reduce((m, p) => (p.to !== undefined && p.to > m ? p.to : m), s.startedAt);
  const floor = Math.max(
    s.startedAt,
    st.current?.since ?? s.startedAt,
    st.lastRelevant?.at ?? s.startedAt,
    lastPauseEnd,
  );
  const at = Math.max(floor, Number.isFinite(obs.at) ? Math.min(ctx.at, Math.max(obs.at, floor)) : ctx.at);

  // DRIFT_SPEC §2: settle the interval that is ending against the context being left,
  // then apply the one being entered — before any segment bookkeeping, because the
  // decision is about time, not about rows. Every branch below builds on `base`.
  const d = withDrift(
    st,
    evaluateDrift(
      st.drift,
      driftContext(st),
      { class: cls, reason, attention: st.attention },
      at,
      thresholds(ctx),
      ctx.newId,
    ),
  );
  const base = d.state;
  const open = st.current;
  if (
    open !== undefined &&
    open.tabId === obs.tabId &&
    open.host === host &&
    open.class === cls &&
    open.reason === reason
  ) {
    // Same context: extend. No new segment, no effect, and lastSeenAt is refreshed at
    // most once a minute — which is what makes an SW restart cost no spurious segment.
    // `reason` is part of the comparison (D-031), so a placeholder title becoming the
    // real one is a NEW segment and no stored segment keeps a stale reason.
    const next = ctx.at - st.lastSeenAt >= LAST_SEEN_REFRESH_MS ? { ...base, lastSeenAt: ctx.at } : base;
    // D-061: the panel reads `ui.snapshot` and nothing else, so a phase that moved here
    // must be published or the user never sees it. `withDrift` returns the state it was
    // given when the evaluation moved nothing, so "an observation that changes nothing
    // writes nothing, and publishes nothing" still holds.
    return ok(next, d.state === st ? d.effects : [...d.effects, { type: "PublishSnapshot" }]);
  }

  // At the cap the open row IS the row the repository will keep extending, and nothing
  // may be appended on top of it: `append` never overwrites an existing [sessionId, seq]
  // (Day 06 review F7), and re-appending the held seq would be refused and the time lost
  // altogether. So a new context past the cap is absorbed into the last segment — which
  // is exactly what invariant 6 ("extend the last segment") already means. Per-host
  // attribution past 5,000 context changes is given up; the session's total is not.
  const cap = ctx.segmentCap ?? SEGMENT_CAP;
  if (open !== undefined && open.segmentSeq >= cap - 1) {
    const next = ctx.at - st.lastSeenAt >= LAST_SEEN_REFRESH_MS ? { ...base, lastSeenAt: ctx.at } : base;
    // D-061: the panel reads `ui.snapshot` and nothing else, so a phase that moved here
    // must be published or the user never sees it. `withDrift` returns the state it was
    // given when the evaluation moved nothing, so "an observation that changes nothing
    // writes nothing, and publishes nothing" still holds.
    return ok(next, d.state === st ? d.effects : [...d.effects, { type: "PublishSnapshot" }]);
  }

  const effects: Effect[] = [...d.effects];
  // Close the open segment. Its row exists already (it was appended when it opened), so
  // only `end` is new: `append` never overwrites a row, so closing is its own effect.
  if (open !== undefined) {
    effects.push({
      type: "CloseSegment",
      sessionId: s.id,
      seq: open.segmentSeq,
      end: Math.max(open.since, at),
    });
  }
  const seq = st.segSeq;
  const opened: Segment = {
    sessionId: s.id,
    seq,
    start: at,
    class: cls,
    reason,
    attention: st.attention,
    ...(host !== undefined && { host }),
  };
  effects.push({ type: "AppendSegment", segment: opened });

  const relevant = cls === "RELEVANT" && !obs.flags.ephemeral && host !== undefined;
  const next: ActiveState = {
    ...base,
    lastSeenAt: ctx.at,
    // At the cap the repository extends the last row instead of inserting, so `segSeq`
    // stops there (D-032 / review C1): `current.segmentSeq` must keep naming the row the
    // repository will actually touch, or every later seq-aware close would be refused.
    segSeq: Math.min(seq + 1, (ctx.segmentCap ?? SEGMENT_CAP) - 1),
    current: {
      segmentSeq: seq,
      tabId: obs.tabId,
      class: cls,
      reason,
      since: at,
      ...(host !== undefined && { host }),
    },
    ...(relevant && { lastRelevant: { tabId: obs.tabId, host, at } }),
  };
  // D-061: this branch is reached only because the tab, host, class or reason changed,
  // and `status` is derived from the drift phase and `current.class` (snapshot.ts
  // `statusOf`) — so `excluded` and `unsure`, like every drift phase, reach the panel
  // only from here. DRIFT_SPEC §1.1 names the panel as well as the badge as the visible
  // consequence of DRIFTED, and neither was wired: the badge carries only the session's
  // existence (`present.ts`, no drift branch), so a drift was invisible in every surface.
  // The engine still publishes nothing when the content is unchanged (`snapshotKey`).
  return ok(next, [...effects, { type: "PublishSnapshot" }]);
}

function startNotification(id: string, task: string, plannedMin: number, generic: boolean): Effect {
  return {
    type: "ShowNotification",
    id: notificationIds(id).start,
    titleKey: "start.title",
    bodyKey: generic ? "start.body.generic" : "start.body",
    vars: generic ? {} : { task, planned: { kind: "duration", ms: plannedMin * MINUTE_MS } },
    generic,
  };
}

export function reduceSession(state: ActiveState | null, input: SessionInput, context: ReduceContext): ReduceResult {
  // A clock that went backwards never moves session time backwards.
  const at = state === null ? context.now : Math.max(context.now, state.lastSeenAt);
  const ctx: Ctx = { ...context, at };
  switch (input.kind) {
    case "command":
      return command(state, input.command, ctx, input.signals);
    case "alarm":
      return alarm(state, input.name, ctx);
    case "idle":
      return idle(state, input, ctx);
    case "focus":
      return focus(state, input, ctx);
    case "tick":
      return tick(state, ctx);
    case "observation":
      return observation(state, input.obs, ctx);
    case "startup":
      return startup(state, input, ctx);
  }
}
