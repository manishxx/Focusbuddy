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
import { type MessageKey, variantCount } from "../messages";
import type { Observation } from "../observation/types";
import { HOUR_MS, RUNG_CHANNELS } from "../policy";
import type { AlertDecision } from "../policy";
import { SEGMENT_CAP } from "../storage/limits";
import { HOSTLESS_REASONS, LIMITS } from "../storage/validate";
import type {
  ActiveSession,
  ActiveState,
  DeliveryChannel,
  EndReason,
  InterventionLevel,
  InterventionRecord,
  Notified,
  Segment,
} from "../types";
import { type AttentionSignals, DEFAULT_SIGNALS, deriveAttention, isAbsent, withSignals } from "./attention";
import {
  closeDrift,
  type DriftContext,
  type DriftResult,
  type DriftThresholds,
  evaluateDrift,
  onTaskDrift,
} from "./drift";
import { parseEmpty, parseMinutes, parseMute, parseNote, parseStartPayload } from "./draft";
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
  ConfirmOutcome,
  Effect,
  ErrorCode,
  FxVars,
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
      ? [
          // The check-in is over: the user came back, which is the answer it was asking
          // for. Clearing it first means the two notifications never sit side by side.
          { type: "ClearNotification", id: notificationIds(st.session.id).alert },
          { type: "ShowRecovery", sessionId: st.session.id, episodeId: r.episodeId },
        ]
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

// ---- interventions (ALERT_SPEC §3, §4; FR-I5, FR-I7, FR-I12) ----

/**
 * The hourly window, pruned, with this delivery appended. Pruning on write keeps the
 * record small and keeps the hourly count honest after a worker restart — a read-time
 * prune would leave a stored array that the 50-entry cap could eventually reject.
 */
function withDelivery(deliveredAt: readonly number[], at: number): number[] {
  return [...deliveredAt.filter((t) => t > at - HOUR_MS), at].slice(-LIMITS.deliveredAt);
}

/**
 * The copy for one check-in (UX_GUIDELINES §3 F4). `generic` is `privateNotifications`
 * (FR-I12) and drops every placeholder, exactly as the start and recovery notifications
 * do; the lint already guarantees each of these keys has a `.generic` sibling.
 *
 * Level 2 **is** delivered from Day 17 (the rung-2 sound, FR-I9), so this copy is now on
 * a live path and the e2e proves a real level-2 record carries it. Level 3 is still decided
 * and never delivered (ALERT_SPEC §6), so its copy is reached only when a policy asks for a
 * level the ladder cannot clamp — the reducer renders what it is told to render rather than
 * second-guessing the decision. This paragraph said "level 2 and 3 … never delivered" until
 * Day 17's own review caught it, one day after Day 17 made it false (D-129).
 */
function alertCopy(
  st: ActiveState,
  level: InterventionLevel,
  repeat: number,
  generic: boolean,
): { titleKey: MessageKey; bodyKey: MessageKey; variant: number; vars: FxVars } {
  const task = st.session.taskLabel;
  const nextStep = (st.session.nextStep ?? "").trim();
  if (level >= 2) {
    if (generic) return { titleKey: "alert.l2.title", bodyKey: "alert.l2.body.generic", variant: 0, vars: {} };
    if (nextStep === "")
      return { titleKey: "alert.l2.title", bodyKey: "alert.l2.body.noNext", variant: 0, vars: { task } };
    return { titleKey: "alert.l2.title", bodyKey: "alert.l2.body", variant: 0, vars: { task, nextStep } };
  }
  // A repeat inside the same episode never opens a fresh conversation (§1.3). **Level 1 only**
  // — the `level >= 2` branch above returns before reaching this, so an escalated repeat gets
  // the level-2 copy rather than the repeat copy. That is intended (§1.3's substance is that a
  // repeat does not start over, and level-2 copy is not an opening nudge either), but it went
  // unexercised until Day 17, because no shipped build had ever delivered rung 2 (D-127).
  const bodyKey: MessageKey =
    repeat > 0 ? (generic ? "nudge.repeat.generic" : "nudge.repeat") : generic ? "nudge.l1.generic" : "nudge.l1";
  // Rotated across the session, not within the episode: `repeat` is 0 for every first
  // alert, so rotating on it would make every session open with the same sentence.
  const variant = st.policy.sessionCount % variantCount(bodyKey);
  return { titleKey: "nudge.title", bodyKey, variant, vars: generic ? {} : { task } };
}

/**
 * How a delivery ended, for the record's channel list. `shown` and `failed` are the two
 * `confirm` outcomes; `attempted` is §4.4's survivor — a `pending` carrying
 * `attemptedAt` that the worker never got to settle (D-080). It is deliberately **not**
 * part of `ConfirmOutcome`: nothing sends it as an input, and widening the input union
 * would let a message from outside claim it.
 */
type DeliveryOutcome = ConfirmOutcome | "attempted";

/**
 * The channels a given outcome actually drove (D-082a). The rule is one line long: a
 * channel is named here **iff** the branch that settles that outcome emits the effect
 * which drives it.
 *
 * - `shown`: `confirm` emits `show()` (SetBadge + PublishSnapshot) and Chrome returned
 *   an id for the notification, so all three carried it.
 * - `failed`: the branch emits `RaiseNotice` and `PublishSnapshot` and **no** `show()`,
 *   so there is no `SetBadge` and the badge never changed. v1 named `"badge"` here and
 *   the record claimed a channel that carried nothing — and D-077's reasoning leaned on
 *   that claim. The panel stays: the snapshot really is published.
 * - `attempted`: the startup settle emits `show()`, so the badge and the panel carry it
 *   now. `"notification"` is **absent on purpose**: Chrome was *asked*, which is all
 *   `attemptedAt` records, and nobody can say it was shown. Claiming it would be the
 *   same untruth this table exists to remove.
 */
const DELIVERED_VIA: Readonly<Record<DeliveryOutcome, readonly DeliveryChannel[]>> = Object.freeze({
  shown: Object.freeze(["badge", "panel", "notification"] as const),
  failed: Object.freeze(["panel"] as const),
  attempted: Object.freeze(["badge", "panel"] as const),
});

/**
 * D-093: the only channels a caller may add to the table above — the ones each rung of
 * ADR-0009's ladder introduces **above** level 1.
 *
 * It is derived from `RUNG_CHANNELS` rather than written out, so the words the record uses
 * and the words the policy asks the shell about are the same words, pinned once. Day 17
 * widens this by adding `sound` to a rung, and nothing here changes.
 *
 * The filter is D-077's guard, kept: `badge`, `panel` and `notification` stay the
 * reducer's own answer, decided from the outcome and nothing else. A shell that passed
 * `"notification"` in `extraVia` could otherwise claim a channel Chrome had refused, which
 * is the exact class of untruth the table was written to remove.
 */
const EXTRA_VIA_ALLOWED: readonly DeliveryChannel[] = Object.freeze([...RUNG_CHANNELS[2], ...RUNG_CHANNELS[3]]);

/**
 * DATA_MODEL §2: no host, no title, and the channels that actually carried it.
 *
 * `level` is the **decision** and `deliveredVia` is the **fact** (D-088). A level-3 record
 * whose `deliveredVia` has no `"overlay"` is not a contradiction: it says the policy
 * decided rung 3 and lists what carried it, and a reader can see exactly what was missing.
 * What would be a lie is the reverse — claiming rung 3 while naming no channel for it —
 * which is why `extraVia` comes from the shell's observation of the delivery and not from
 * `pending.level`.
 */
function interventionRecord(
  st: ActiveState,
  pending: NonNullable<ActiveState["pending"]>,
  outcome: DeliveryOutcome,
  extraVia: readonly DeliveryChannel[] = [],
): InterventionRecord {
  const base = DELIVERED_VIA[outcome];
  const extra = extraVia.filter((c) => EXTRA_VIA_ALLOWED.includes(c) && !base.includes(c));
  return {
    sessionId: st.session.id,
    id: pending.interventionId,
    episodeId: pending.episodeId,
    level: pending.level,
    createdAt: pending.createdAt,
    deliveredVia: [...base, ...new Set(extra)],
  };
}

/**
 * Asks the policy whether this evaluation deserves a check-in, and writes `pending` if
 * it does (ALERT_SPEC §4.1: `pending` and **nothing else**; the counters move when the
 * delivery settles).
 *
 * **Where this is called from, and why it is not inside `withDrift`.** `withDrift`
 * applies a drift *result*, and returns the state it was given when the evaluation
 * moved nothing — which is the rule that keeps "a tick that changes nothing writes
 * nothing" true. A repeat, however, becomes due precisely when nothing has moved: the
 * phase is still DRIFTED, the accumulator is held at its crossing value, and all that
 * changed is that the cooldown expired. Putting the call inside `withDrift` would make
 * every repeat wait for the next *context change*, so a user sitting on one irrelevant
 * page — the exact case the ladder exists for — would be alerted once and never again.
 * It is called instead from the two evaluation paths an ACTIVE session has, after the
 * drift result is applied: `observation` and `tick`. The tick runs every 30 s, so a
 * repeat is at most one tick late, and every path still publishes what Day 14's D-061
 * made it publish — this adds effects, and removes none.
 */
function alertFor(st: ActiveState, ctx: Ctx): { state: ActiveState; effects: Effect[] } {
  const decide = ctx.decideAlert;
  const none = { state: st, effects: [] };
  if (decide === undefined || st.session.state !== "ACTIVE") return none;
  let decision: AlertDecision;
  try {
    decision = decide(st, ctx.at);
  } catch {
    // A policy that threw must not lose the drift evaluation it was asked about: the
    // engine's own catch would drop the whole input and with it the phase that moved.
    return { state: st, effects: [{ type: "Diag", code: "E_POLICY_THREW" }] };
  }
  if (decision.kind === "silent") return none;
  const open = st.current;
  if (open === undefined) {
    // `pending.tabId` names the tab the check-in is about, and there is no honest value
    // for it with no open context. Not reachable from the live pipeline (an observation
    // always leaves one), so it is recorded rather than silently treated as a silence.
    return { state: st, effects: [{ type: "Diag", code: "E_ALERT_NO_CONTEXT" }] };
  }
  const pending: NonNullable<ActiveState["pending"]> = {
    interventionId: decision.interventionId,
    episodeId: decision.episodeId,
    level: decision.level,
    createdAt: ctx.at,
    tabId: open.tabId,
    ...(open.host !== undefined && { host: open.host }),
  };
  const copy = alertCopy(st, decision.level, decision.repeat, ctx.privateNotifications);
  return {
    state: { ...st, pending, lastSeenAt: ctx.at },
    effects: [
      {
        type: "DeliverAlert",
        sessionId: st.session.id,
        interventionId: decision.interventionId,
        episodeId: decision.episodeId,
        level: decision.level,
        ...(decision.clampedFrom !== undefined && { clampedFrom: decision.clampedFrom }),
        generic: ctx.privateNotifications,
        ...copy,
      },
      // D-093: level 3 is the notification **plus** the overlay, so the overlay is a second
      // delivery effect and not a consequence of the state. It follows `DeliverAlert`
      // rather than preceding it so the notification — which is fast and cannot be
      // refused per page — is never waiting on two `executeScript` round trips. The one
      // `confirm` for this intervention is queued by whichever of the two runs last; the
      // effect runner owns that, because only it knows what the other effect did.
      // AUDIO_SPEC §4: rung 2 is the notification **plus** the sound, so the sound is a
      // second delivery effect for exactly the same reason the overlay is one (D-093) — its
      // outcome has to reach `deliveredVia`, and only the shell knows what it was. It
      // follows `DeliverAlert` so the notification, which is fast and cannot be refused per
      // page, never waits on a document that may have to be created first.
      //
      // `RUNG_CHANNELS` is not cumulative (ADR-0009, `alert.ts`): rung 3 names the overlay
      // and not the sound, so a level-3 check-in emits no `PlaySound`. That is deliberate
      // and recorded there, not an omission here.
      ...(decision.level === 2 ? [{ type: "PlaySound" as const, interventionId: decision.interventionId }] : []),
      ...(decision.level === 3
        ? [
            {
              type: "ShowOverlay" as const,
              interventionId: decision.interventionId,
              tabId: open.tabId,
              taskLabel: st.session.taskLabel,
            },
          ]
        : []),
    ],
  };
}

/**
 * The delivery settled (ALERT_SPEC §4.3). `shown` moves the counters and clears
 * `pending`; `failed` clears `pending`, moves **nothing**, and raises the notice — a
 * user who was never actually interrupted has not spent a cap (FR-I10).
 *
 * An outcome that names no open `pending` changes nothing. That is the restart case:
 * D-069 cleared the `pending` at startup, and re-applying its outcome would count a
 * delivery whose state is long gone.
 */
function confirm(
  st: ActiveState | null,
  interventionId: string,
  outcome: ConfirmOutcome,
  ctx: Ctx,
  extraVia: readonly DeliveryChannel[] = [],
): ReduceResult {
  if (st === null) return ok(null, []);
  const pending = st.pending;
  if (pending === undefined || pending.interventionId !== interventionId) return ok(st, []);
  const settled: ActiveState = { ...st, lastSeenAt: ctx.at };
  delete settled.pending;
  const record: Effect = { type: "RecordIntervention", record: interventionRecord(st, pending, outcome, extraVia) };
  if (outcome === "failed") {
    return ok(settled, [
      record,
      { type: "RaiseNotice", code: "notifications_unavailable" },
      { type: "PublishSnapshot" },
    ]);
  }
  const next: ActiveState = {
    ...settled,
    policy: {
      ...st.policy,
      // Day 20 reads the ladder position from here and needs no migration (§3).
      level: pending.level,
      lastDeliveredAt: ctx.at,
      deliveredAt: withDelivery(st.policy.deliveredAt, ctx.at),
      sessionCount: st.policy.sessionCount + 1,
      repeatsByEpisode: {
        ...st.policy.repeatsByEpisode,
        [pending.episodeId]: (st.policy.repeatsByEpisode[pending.episodeId] ?? 0) + 1,
      },
    },
  };
  // `show` is the badge, the tooltip and the snapshot: the check-in badge (`?`) exists
  // only once a check-in has actually been delivered, so it can only be set here.
  return ok(next, [record, ...show(next, ctx)]);
}

/**
 * FR-I11 / BR-7, and the `mute-and-pause` composite. The user's own choice outranks the
 * policy (§1.4), so this needs no cooldown, cap or phase check: it applies at once.
 * `0` unmutes, `-1` mutes until the session's end **as it stands when the mute is set**,
 * and `alsoPause` pauses in the same reducer pass, which is what makes "muted and
 * paused" impossible to half-apply.
 *
 * D-082b: the instant written here is a snapshot of `endsAt`, and the session's end can
 * move afterwards. `session.extend` moves it, so the quiet used to stop short of the end
 * it was asked to run to; `extend` therefore re-pins a mute that is pinned to the end
 * (see `repinSessionMute`). The comment this replaces claimed an extension already did
 * not shorten the quiet, which was the opposite of what the code did.
 */
function muteSet(st: ActiveState | null, minutes: number, alsoPause: boolean, ctx: Ctx): ReduceResult {
  if (st === null || st.session.state === "ENDING") return fail(st, "invalid_state");
  const auto = autoEnd(st, ctx);
  if (auto !== null) return auto;
  const s = st.session;
  const policy = { ...st.policy };
  if (minutes === 0) delete policy.mutedUntil;
  else policy.mutedUntil = minutes < 0 ? endsAt(s, ctx.at) : ctx.at + minutes * MINUTE_MS;
  const muted: ActiveState = { ...st, policy, lastSeenAt: ctx.at };
  if (!alsoPause || s.state !== "ACTIVE") return ok(muted, show(muted, ctx), { mutedUntil: policy.mutedUntil ?? null });
  const paused = toPaused(muted, ctx, ctx.at, "pause");
  return { ...paused, data: { mutedUntil: policy.mutedUntil ?? null } };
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
    { type: "ClearNotification", id: ids.alert },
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
    // An acknowledgement from before the pause is stale the moment the session pauses,
    // and so is a check-in: a notification with "Back to task" on it must not outlive the
    // session's being runnable. The episode has just been closed, so nothing will answer.
    { type: "ClearNotification", id: notificationIds(s.id).recovery },
    { type: "ClearNotification", id: notificationIds(s.id).alert },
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
    case "mute.set": {
      const m = parseMute(p);
      if (!m.ok) return fail(st, m.error);
      return muteSet(st, m.value.minutes, m.value.alsoPause, ctx);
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

/**
 * D-082b: "mute for the rest of this session" means the session's **natural end**,
 * however the session is extended — and `muteSet` can only write the end as it stood at
 * the time, because `policy.mutedUntil` is one instant and there is no field saying what
 * it was pinned to. So the pin is re-made here, on the one path that moves the end.
 *
 * The predicate is exact equality with the end *before* the extension, which is why this
 * cannot catch an ordinary timed mute by accident in the case that matters: for an
 * ACTIVE session with no open pause `endsAt` is time-invariant
 * (`startedAt + totalMs + pausedMs`), so the value `muteSet` stored is the value read
 * back here, and a 60-minute mute lands on it only if the user asked for exactly the
 * remaining time. Erring that way adds quiet rather than removing it, which is the
 * direction §1.1 asks for.
 *
 * Known gap, reported rather than widened: a **pause** also moves the end (it adds to
 * `pausedMs`), and a mute pinned before a pause is not re-pinned when the pause closes.
 * No alert can fire while a session is paused (`not_active`), so the loss is the tail
 * after resuming. The ruling names the extension case; the pause case needs its own pass
 * over every path that closes a pause, and is not quietly bolted on here.
 */
function repinSessionMute(next: ActiveState, before: ActiveSession, ctx: Ctx): ActiveState {
  const pinned = next.policy.mutedUntil;
  if (pinned === undefined || pinned !== endsAt(before, ctx.at)) return next;
  return { ...next, policy: { ...next.policy, mutedUntil: endsAt(next.session, ctx.at) } };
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
  const next = repinSessionMute(withSession(st, { extensionsMin: s.extensionsMin + added }, ctx.at), s, ctx);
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
  // ALERT_SPEC §4: the policy is asked on every evaluation of an ACTIVE session, not
  // only on one that moved — see `alertFor` for why a repeat depends on it. A delivery
  // writes `pending`, so the state is no longer identical and the write happens; a
  // silence returns the state untouched and this path still writes nothing.
  const a = alertFor(next, ctx);
  return ok(a.state, [
    ...d.effects,
    ...presentation(a.state, ctx.at, ctx.privateNotifications),
    ...visible,
    ...a.effects,
  ]);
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
  // ALERT_SPEC §4.4 (D-069, amended by D-080): a `pending` that survived the worker is
  // never re-shown — re-raising a stale check-in for a drift that may be long over is
  // worse than missing one — but whether it is *counted* now turns on `attemptedAt`.
  // Settled first, so every branch below — including the ones that end the session —
  // works on a state with no half-finished delivery in it.
  const survivor = settleSurvivor(st, ctx);
  const result0 = startupInner(survivor.state, input, ctx);
  // The record and the badge belong to a state that was persisted. If the inner reducer
  // refused the input, nothing is written, so nothing may be recorded either.
  const result =
    survivor.effects.length === 0 || result0.error !== undefined
      ? result0
      : { ...result0, effects: [...survivor.effects, ...result0.effects] };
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
 * ALERT_SPEC §4.4 (D-080): the state with any surviving `pending` settled, by identity
 * when there is none. **An attempt that was actually made counts.**
 *
 * The two cases are split on the one thing the product actually knows about a survivor:
 * whether Chrome was ever asked. The shell stamps `pending.attemptedAt` durably,
 * immediately before it calls `notifications.create` (see `stampAttempt` in
 * `shell/engine/engine.ts`), so the field is present exactly when the delivery effect
 * was reached.
 *
 * - **`attemptedAt` absent** — the worker died between the persist and the effect, so
 *   nothing was ever shown. Dropped uncounted, which is what D-069 did for every
 *   survivor and stays right for this one.
 * - **`attemptedAt` set** — a notification may well be on the user's screen. Settled
 *   exactly as a delivery: the record is written and `sessionCount`, `deliveredAt`,
 *   `lastDeliveredAt` and `repeatsByEpisode` all move, so the cooldown is spent and the
 *   next tick cannot interrupt the same person again inside it. Dropping it uncounted
 *   left `lastDeliveredAt` unset and every counter empty, which unbound the cooldown,
 *   both caps and the three-per-episode limit at once, and left no trace of either
 *   interruption.
 *
 * The counters move to **`attemptedAt`**, not to `ctx.at`. The interruption happened
 * when Chrome was asked; dating it to the restart would make a worker that was down for
 * an hour start a fresh ten-minute cooldown now, and would put a stale entry in the
 * hourly window. In the case this exists for — a worker that dies and comes back inside
 * a tick — the two are seconds apart and the cooldown is spent either way.
 *
 * `show()` is emitted for the same reason `confirm` emits it: the check-in badge exists
 * only once a check-in has been delivered, and this is the moment this one is. It is
 * also what makes the record's `"badge"`/`"panel"` channels true rather than asserted.
 */
function settleSurvivor(st: ActiveState | null, ctx: Ctx): { state: ActiveState | null; effects: Effect[] } {
  if (st === null || st.pending === undefined) return { state: st, effects: [] };
  const pending = st.pending;
  const dropped = { ...st };
  delete dropped.pending;
  const attemptedAt = pending.attemptedAt;
  if (attemptedAt === undefined) return { state: dropped, effects: [] };
  const next: ActiveState = {
    ...dropped,
    policy: {
      ...st.policy,
      // Day 20 reads the ladder position from here, exactly as `confirm` writes it (§3).
      level: pending.level,
      lastDeliveredAt: attemptedAt,
      deliveredAt: withDelivery(st.policy.deliveredAt, attemptedAt),
      sessionCount: st.policy.sessionCount + 1,
      repeatsByEpisode: {
        ...st.policy.repeatsByEpisode,
        [pending.episodeId]: (st.policy.repeatsByEpisode[pending.episodeId] ?? 0) + 1,
      },
    },
  };
  return {
    state: next,
    effects: [{ type: "RecordIntervention", record: interventionRecord(st, pending, "attempted") }, ...show(next, ctx)],
  };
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
    const same = alertFor(next, ctx);
    return ok(same.state, [
      ...(d.state === st ? d.effects : [...d.effects, { type: "PublishSnapshot" } as const]),
      ...same.effects,
    ]);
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
    const capped = alertFor(next, ctx);
    return ok(capped.state, [
      ...(d.state === st ? d.effects : [...d.effects, { type: "PublishSnapshot" } as const]),
      ...capped.effects,
    ]);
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
  const alerted = alertFor(next, ctx);
  return ok(alerted.state, [...effects, { type: "PublishSnapshot" }, ...alerted.effects]);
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
    case "confirm":
      return confirm(state, input.interventionId, input.outcome, ctx, input.extraVia ?? []);
    case "startup":
      return startup(state, input, ctx);
  }
}
