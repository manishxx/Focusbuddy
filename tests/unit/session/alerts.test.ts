// ALERT_SPEC §3, §4 and §5 in the reducer: where the policy is asked, what `pending`
// means, what settling a delivery moves, and what a restart does to a half-finished one.
//
// Most of these drive the **real** policy (`src/core/policy`), because the rules that
// can break here are the joins between the two halves — which counter the policy reads,
// and when it is asked at all — and a stub policy would assert the join against itself.
// Where a test is about the reducer honouring a decision it did not make (a level the
// ladder cannot reach today, a policy that throws), the decision is stubbed, and the
// test says so.
import { describe, expect, it } from "vitest";
import { decideAlert } from "../../../src/core/policy";
import { DAY15_CHANNELS } from "../policy/helpers";
import type { AlertDecision } from "../../../src/core/policy";
import { buildSessionRecord } from "../../../src/core/session/summary";
import { defaultPreferences } from "../../../src/core/storage/defaults";
import type { Classification, Observation } from "../../../src/core/observation";
import type { Effect, ReduceContext, SessionInput } from "../../../src/core/session/types";
import type { ActiveState, InterventionRecord, Preferences } from "../../../src/core/types";
import { badge, cmd, MIN, run, started, T0, title, types, valid } from "./helpers";

const SEC = 1_000;
const DRIFT_SEC = 90;

const irrelevant: Classification = { class: "LIKELY_IRRELEVANT", reason: "distraction_rule", confidence: "high" };

const obs = (at: number, tabId = 7): Observation => ({
  tabId,
  at,
  flags: { excluded: false, internal: false, placeholder: false, ephemeral: false },
  volatile: { title: "a page" },
  host: "news.example.com",
});

const seeing = (at: number, tabId = 7): SessionInput => ({ kind: "observation", obs: obs(at, tabId) });

/** The real policy, wired as the engine wires it (ALERT_SPEC §2, amended signature). */
function policy(over: Partial<Preferences> = {}): Partial<ReduceContext> {
  const prefs: Preferences = { ...defaultPreferences(), ...over };
  let n = 0;
  return {
    classify: () => irrelevant,
    decideAlert: (state, now) => decideAlert(state, prefs, now, { newId: () => `iv${++n}`, channels: DAY15_CHANNELS }),
  };
}

const deliveries = (fx: readonly Effect[]) =>
  fx.filter((e): e is Extract<Effect, { type: "DeliverAlert" }> => e.type === "DeliverAlert");

const notices = (fx: readonly Effect[]) => fx.flatMap((e) => (e.type === "RaiseNotice" ? [e.code] : []));

const records = (fx: readonly Effect[]) => fx.flatMap((e) => (e.type === "RecordIntervention" ? [e.record] : []));

/** The same context with no policy in it: the phases are reached without any check-in. */
function withoutPolicy(ctx: Partial<ReduceContext>): Partial<ReduceContext> {
  const rest = { ...ctx };
  delete rest.decideAlert;
  return rest;
}

/** A session that has just crossed into DRIFTED, with no check-in decided yet. */
function drifted(ctx: Partial<ReduceContext>, mode = "gentle"): { state: ActiveState; at: number } {
  const st = started(T0, { mode });
  const quiet = withoutPolicy(ctx);
  const seen = valid(run(st, seeing(T0 + MIN), T0 + MIN, quiet));
  const at = T0 + MIN + DRIFT_SEC * SEC;
  const state = valid(run(seen, { kind: "tick" }, at, quiet));
  expect(state.drift.phase).toBe("DRIFTED");
  return { state, at };
}

/** Delivers and settles one check-in at `at`, the way the engine does. */
function deliverAndSettle(
  state: ActiveState,
  at: number,
  ctx: Partial<ReduceContext>,
  outcome: "shown" | "failed" = "shown",
): { state: ActiveState; delivered: Extract<Effect, { type: "DeliverAlert" }>; effects: Effect[] } {
  const asked = run(state, { kind: "tick" }, at, ctx);
  const delivered = deliveries(asked.effects)[0];
  expect(delivered).toBeDefined();
  const pending = valid(asked);
  const settled = run(pending, { kind: "confirm", interventionId: delivered?.interventionId ?? "", outcome }, at, ctx);
  return {
    state: valid(settled),
    delivered: delivered as Extract<Effect, { type: "DeliverAlert" }>,
    effects: settled.effects,
  };
}

describe("§4.1 the delivery is written before it is performed", () => {
  it("a decided check-in writes `pending` and increments nothing else", () => {
    const ctx = policy();
    const { state, at } = drifted(ctx);
    const r = run(state, { kind: "tick" }, at + SEC, ctx);
    const next = valid(r);
    const [fx] = deliveries(r.effects);
    expect(fx).toBeDefined();
    expect(next.pending).toMatchObject({
      interventionId: fx?.interventionId,
      episodeId: state.drift.episodeId,
      level: 1,
      tabId: 7,
      host: "news.example.com",
    });
    // §4.1: *nothing else*. A build that counted the delivery here would spend a cap on
    // a notification Chrome may yet refuse, and double-count it when the outcome lands.
    expect(next.policy).toEqual(state.policy);
  });

  it("the state is complete before the effect: `pending` names the very check-in delivered", () => {
    const ctx = policy();
    const { state, at } = drifted(ctx);
    const r = run(state, { kind: "tick" }, at + SEC, ctx);
    const [fx] = deliveries(r.effects);
    // Not a comparison of a value with itself: the id travels from the policy into the
    // persisted record and into the effect, and these are the two ends of that journey.
    expect(valid(r).pending?.interventionId).toBe(fx?.interventionId);
    expect(fx?.sessionId).toBe(state.session.id);
    expect(fx?.episodeId).toBe(state.drift.episodeId);
  });
});

describe("§4.3 settling a delivery", () => {
  it("`shown` moves all four counters and clears `pending`", () => {
    const ctx = policy();
    const { state, at } = drifted(ctx);
    const episodeId = state.drift.episodeId ?? "";
    const done = deliverAndSettle(state, at + SEC, ctx);
    expect(done.state.pending).toBeUndefined();
    expect(done.state.policy.sessionCount).toBe(1);
    expect(done.state.policy.lastDeliveredAt).toBe(at + SEC);
    expect(done.state.policy.deliveredAt).toEqual([at + SEC]);
    expect(done.state.policy.level).toBe(1);
    // The counter the policy reads as "alerts already delivered in this episode". The
    // first one must leave it at 1: at 0, Strict's second alert comes back at level 1
    // and the episode gets four alerts instead of three.
    expect(done.state.policy.repeatsByEpisode[episodeId]).toBe(1);
  });

  it("`failed` clears `pending`, moves nothing, and raises the notice", () => {
    const ctx = policy();
    const { state, at } = drifted(ctx);
    const done = deliverAndSettle(state, at + SEC, ctx, "failed");
    expect(done.state.pending).toBeUndefined();
    expect(done.state.policy).toEqual(state.policy);
    expect(notices(done.effects)).toEqual(["notifications_unavailable"]);
    // D-082a: it is still recorded, and recorded as what it was. This branch emits no
    // `show()`, so there is no `SetBadge` in its effects and the badge never changed —
    // the record claiming `"badge"` was naming a channel that carried nothing. The
    // snapshot *is* published, so the panel stays.
    expect(badge(done.effects)).toBeUndefined();
    expect(types(done.effects)).toContain("PublishSnapshot");
    expect(records(done.effects)[0]?.deliveredVia).toEqual(["panel"]);
  });

  it("the badge is the test of the `badge` channel, not the comment above the record", () => {
    // The negative control for D-082a, kept as a test of its own: on the two outcomes
    // that *do* drive the badge, `SetBadge` is in the effects; on the one that does not,
    // it is absent — and the record says exactly that, outcome by outcome. A record that
    // named `"badge"` without a `SetBadge` beside it is the defect, and asserting the
    // list alone could never see it.
    const ctx = policy();
    const { state, at } = drifted(ctx);
    const shown = deliverAndSettle(state, at + SEC, ctx, "shown");
    expect(badge(shown.effects)).toMatchObject({ text: "?" });
    expect(records(shown.effects)[0]?.deliveredVia).toContain("badge");
    const failedRun = deliverAndSettle(state, at + SEC, ctx, "failed");
    expect(badge(failedRun.effects)).toBeUndefined();
    expect(records(failedRun.effects)[0]?.deliveredVia).not.toContain("badge");
  });

  it("an outcome that names no open `pending` changes nothing", () => {
    const ctx = policy();
    const { state, at } = drifted(ctx);
    const done = deliverAndSettle(state, at + SEC, ctx);
    const again = run(
      done.state,
      { kind: "confirm", interventionId: done.delivered.interventionId, outcome: "shown" },
      at + 2 * SEC,
      ctx,
    );
    expect(again.state?.policy.sessionCount).toBe(1);
    expect(again.effects).toEqual([]);
    const other = run(
      done.state,
      { kind: "confirm", interventionId: "someone-else", outcome: "shown" },
      at + 2 * SEC,
      ctx,
    );
    expect(other.state?.policy.sessionCount).toBe(1);
  });

  it("the shown record carries the notification, no host and no title", () => {
    const ctx = policy();
    const { state, at } = drifted(ctx);
    const done = deliverAndSettle(state, at + SEC, ctx);
    const [record] = records(done.effects);
    expect(record).toMatchObject({
      sessionId: state.session.id,
      level: 1,
      deliveredVia: ["badge", "panel", "notification"],
    });
    expect(JSON.stringify(record)).not.toContain("news.example.com");
    expect(JSON.stringify(record)).not.toContain("a page");
  });
});

describe("§4.4 / D-069, D-080 a `pending` that survives the worker", () => {
  /** The state the reducer leaves behind after deciding a check-in and before it settles. */
  function halfDelivered(ctx: Partial<ReduceContext>): { state: ActiveState; at: number } {
    const { state, at } = drifted(ctx);
    const withPending = valid(run(state, { kind: "tick" }, at + SEC, ctx));
    expect(withPending.pending).toBeDefined();
    return { state: withPending, at: at + SEC };
  }

  it("with no `attemptedAt` is cleared at startup, delivering nothing and counting nothing", () => {
    // The worker died before the delivery effect ran, so Chrome was never asked and
    // nothing was ever on screen. This half of §4.4 is unchanged by D-080.
    const ctx = policy();
    const { state, at } = halfDelivered(ctx);
    const woken = run(state, { kind: "startup" }, at + 10 * MIN, ctx);
    const next = valid(woken);
    expect(next.pending).toBeUndefined();
    expect(deliveries(woken.effects)).toEqual([]);
    expect(records(woken.effects)).toEqual([]);
    expect(next.policy.sessionCount).toBe(0);
    expect(next.policy.lastDeliveredAt).toBeUndefined();
    expect(next.policy.deliveredAt).toEqual([]);
    expect(next.policy.repeatsByEpisode).toEqual({});
  });

  it("with `attemptedAt` is settled as a delivery: record, every counter, and the cooldown", () => {
    // D-080's blocker. Chrome *was* asked — the shell stamps `attemptedAt` immediately
    // before the call — so a notification may well be on the user's screen. Dropping it
    // uncounted left `lastDeliveredAt` unset and every counter empty, which unbound the
    // cooldown, both caps and the three-per-episode limit at once.
    const ctx = policy();
    const { state, at } = halfDelivered(ctx);
    const episodeId = state.drift.episodeId ?? "";
    const attemptedAt = at + 2 * SEC;
    const attempted: ActiveState = {
      ...state,
      pending: { ...(state.pending as NonNullable<ActiveState["pending"]>), attemptedAt },
    };
    const woken = run(attempted, { kind: "startup" }, at + 20 * SEC, ctx);
    const next = valid(woken);
    expect(next.pending).toBeUndefined();
    // Never re-shown: counting it is not the same as repeating it.
    expect(deliveries(woken.effects)).toEqual([]);
    expect(next.policy.sessionCount).toBe(1);
    expect(next.policy.repeatsByEpisode[episodeId]).toBe(1);
    expect(next.policy.level).toBe(1);
    // Dated to the attempt, not to the restart: the interruption happened when Chrome
    // was asked, and a worker that was down for an hour must not start a fresh cooldown.
    expect(next.policy.lastDeliveredAt).toBe(attemptedAt);
    expect(next.policy.deliveredAt).toEqual([attemptedAt]);
  });

  it("the settled survivor is recorded, and claims only the channels this settle drove", () => {
    const ctx = policy();
    const { state, at } = halfDelivered(ctx);
    const pending = state.pending as NonNullable<ActiveState["pending"]>;
    const attempted: ActiveState = { ...state, pending: { ...pending, attemptedAt: at + SEC } };
    const woken = run(attempted, { kind: "startup" }, at + 20 * SEC, ctx);
    const [record] = records(woken.effects);
    expect(record).toMatchObject({ id: pending.interventionId, episodeId: pending.episodeId, level: 1 });
    // The honest list (D-080, D-082a). The badge and the panel carry it **now**, and the
    // `SetBadge` beside this record is the proof. `"notification"` is absent on purpose:
    // `attemptedAt` records that Chrome was *asked*, and nobody can say it was shown —
    // claiming the channel would be exactly the false claim D-082a removes elsewhere.
    expect(record?.deliveredVia).toEqual(["badge", "panel"]);
    expect(badge(woken.effects)).toMatchObject({ text: "?" });
  });

  it("the settled survivor spends the cooldown, so the next tick stays quiet", () => {
    // The user-visible consequence, driven rather than asserted: the very next tick used
    // to deliver a second check-in within 30 seconds, inside a 15-minute cooldown, and
    // leave no trace of either.
    const ctx = policy();
    const { state, at } = halfDelivered(ctx);
    const pending = state.pending as NonNullable<ActiveState["pending"]>;
    const attempted: ActiveState = { ...state, pending: { ...pending, attemptedAt: at + SEC } };
    const woken = valid(run(attempted, { kind: "startup" }, at + 20 * SEC, ctx));
    expect(woken.drift.phase).toBe("DRIFTED");
    const tick = run(woken, { kind: "tick" }, at + 50 * SEC, ctx);
    expect(deliveries(tick.effects)).toEqual([]);
    // ...and it is quiet for the cooldown's own reason, not by accident.
    const decided = decideAlert(woken, defaultPreferences(), at + 50 * SEC, {
      newId: () => "probe",
      channels: DAY15_CHANNELS,
    });
    expect(decided).toEqual({ kind: "silent", reason: "cooldown" });
    // Past the gentle cooldown it is released again, so this spends the cooldown and
    // does not mute the episode for ever.
    const later = run(woken, { kind: "tick" }, at + 16 * MIN, ctx);
    expect(deliveries(later.effects)).toHaveLength(1);
  });
});

describe("§4 where the policy is asked", () => {
  it("a tick with nothing moving still delivers the repeat the cooldown has released", () => {
    // The rule a `withDrift`-only implementation breaks: after the first alert the
    // phase, the accumulator and the open context all stay exactly as they were, so the
    // *only* thing that changes before the repeat is due is the clock.
    const ctx = policy({ cooldownMin: { gentle: 10, adaptive: 10, strict: 3 } });
    const { state, at } = drifted(ctx);
    const first = deliverAndSettle(state, at + SEC, ctx);
    // Inside the cooldown: silence, and no write.
    const quiet = run(first.state, { kind: "tick" }, at + 5 * MIN, ctx);
    expect(deliveries(quiet.effects)).toEqual([]);
    // Past it: the repeat, with no observation in between.
    const due = run(first.state, { kind: "tick" }, at + 11 * MIN, ctx);
    expect(deliveries(due.effects)).toHaveLength(1);
    expect(valid(due).pending?.episodeId).toBe(state.drift.episodeId);
  });

  it("an observation that changes nothing else still carries the check-in", () => {
    const ctx = policy();
    const { state, at } = drifted(ctx);
    // The same tab, host, class and reason: the "extend" branch, which writes no segment.
    const r = run(state, seeing(at + SEC), at + SEC, ctx);
    expect(deliveries(r.effects)).toHaveLength(1);
    // D-061 must not regress. Writing `pending` changes nothing the panel can see — the
    // badge and the status row move when the delivery settles — so this branch still
    // publishes nothing, exactly as it did on Day 14, and the settling publishes.
    expect(r.effects.some((e) => e.type === "PublishSnapshot")).toBe(false);
    const [fx] = deliveries(r.effects);
    const settled = run(
      valid(r),
      { kind: "confirm", interventionId: fx?.interventionId ?? "", outcome: "shown" },
      at + SEC,
      ctx,
    );
    expect(settled.effects.some((e) => e.type === "PublishSnapshot")).toBe(true);
  });

  it("is never asked for a session that is not ACTIVE", () => {
    const ctx = policy();
    const { state, at } = drifted(ctx);
    const paused = valid(run(state, { kind: "command", command: { type: "session.pause", payload: {} } }, at, ctx));
    const r = run(paused, { kind: "tick" }, at + MIN, ctx);
    expect(deliveries(r.effects)).toEqual([]);
  });

  it("a policy that throws loses the drift evaluation it was asked about to nobody", () => {
    const ctx = {
      ...policy(),
      decideAlert: (): AlertDecision => {
        throw new Error("boom");
      },
    };
    const { state, at } = drifted(ctx);
    const r = run(state, { kind: "tick" }, at + SEC, ctx);
    expect(r.error).toBeUndefined();
    expect(r.effects.some((e) => e.type === "Diag" && e.code === "E_POLICY_THREW")).toBe(true);
  });
});

describe("§3 the copy and the ladder", () => {
  it("the first check-in asks about the task and a repeat does not start again", () => {
    const ctx = policy({ cooldownMin: { gentle: 10, adaptive: 10, strict: 3 } });
    const { state, at } = drifted(ctx);
    const first = deliverAndSettle(state, at + SEC, ctx);
    expect(first.delivered.bodyKey).toBe("nudge.l1");
    expect(first.delivered.vars).toEqual({ task: "Write report" });
    const repeat = deliverAndSettle(first.state, at + 11 * MIN, ctx);
    expect(repeat.delivered.bodyKey).toBe("nudge.repeat");
  });

  it("private notifications drop the task from the body (FR-I12)", () => {
    const ctx = { ...policy(), privateNotifications: true };
    const { state, at } = drifted(ctx);
    const r = run(state, { kind: "tick" }, at + SEC, ctx);
    const [fx] = deliveries(r.effects);
    expect(fx?.generic).toBe(true);
    expect(fx?.bodyKey).toBe("nudge.l1.generic");
    expect(fx?.vars).toEqual({});
  });

  it("a level the policy decided above level 1 is rendered as that level, not quietly as a nudge", () => {
    // A stubbed decision: no shell can deliver level 2 today, so the reducer's job here
    // is only to render what it was told, and Day 17 must not have to change it.
    const ctx: Partial<ReduceContext> = {
      classify: () => irrelevant,
      decideAlert: (state): AlertDecision => ({
        kind: "deliver",
        level: 2,
        interventionId: "iv2",
        episodeId: state.drift.episodeId ?? "",
        repeat: 1,
      }),
    };
    const { state, at } = drifted(ctx);
    const r = run(state, { kind: "tick" }, at + SEC, ctx);
    const [fx] = deliveries(r.effects);
    expect(fx?.level).toBe(2);
    expect(fx?.titleKey).toBe("alert.l2.title");
    expect(fx?.bodyKey).toBe("alert.l2.body");
    expect(fx?.vars).toEqual({ task: "Write report", nextStep: "Outline section 2" });
  });
});

describe("UX_GUIDELINES §2.1 the badge", () => {
  it("reads `?` only once a check-in has been delivered, and goes back to `ON` on recovery", () => {
    const ctx = policy();
    const { state, at } = drifted(ctx);
    // DRIFTED, nothing delivered yet: the panel says "Check-in waiting", the badge does
    // not change (U2's rule is that only a delivered alert claims the toolbar).
    expect(badge(run(state, { kind: "tick" }, at + 1, ctx).effects)).toMatchObject({ text: "ON" });
    const done = deliverAndSettle(state, at + SEC, ctx);
    expect(badge(done.effects)).toMatchObject({ text: "?" });
    expect(title(done.effects)).toMatchObject({ key: "tooltip.checkin" });
    // A real return: a RELEVANT page, then the recovery threshold. The badge is the
    // product's only always-visible surface, so it must not keep claiming a check-in
    // after the episode it belonged to has closed.
    const relevant: Partial<ReduceContext> = {
      ...ctx,
      classify: () => ({ class: "RELEVANT", reason: "allowed_host", confidence: "high" }),
    };
    const seen = valid(run(done.state, seeing(at + 2 * SEC), at + 2 * SEC, relevant));
    expect(seen.drift.phase).toBe("RECOVERING");
    const back = run(seen, { kind: "tick" }, at + 30 * SEC, relevant);
    expect(valid(back).drift.phase).toBe("ON_TASK");
    expect(badge(back.effects)).toMatchObject({ text: "ON" });
  });
});

describe("the summary's intervention counts (FR-I7)", () => {
  it("counts this session's records only, and never another session's", () => {
    const ctx = policy();
    const { state, at } = drifted(ctx);
    const mine: InterventionRecord = {
      id: "iv0",
      sessionId: state.session.id,
      episodeId: state.drift.episodeId ?? "e",
      level: 1,
      createdAt: at,
      deliveredVia: ["badge", "panel", "notification"],
    };
    const record = buildSessionRecord(
      state,
      "user_stop",
      at + MIN,
      [],
      [
        { ...mine, id: "iv1", response: "back", respondedAt: at + 1 },
        { ...mine, id: "iv2" },
        { ...mine, id: "iv3", response: "back", respondedAt: at + 2 },
        // Another session's row, which the repository can hand over after a delete race.
        { ...mine, id: "iv4", sessionId: "someone-else", response: "stop", respondedAt: at + 3 },
      ],
    );
    expect(record.summary.interventions).toBe(3);
    // Answers given, not interventions: the unanswered one is in neither tally, and it
    // is deliberately not counted as "ignored" (ALERT_SPEC §5.3 is Day 20's).
    expect(record.summary.responses).toEqual({ back: 2 });
  });

  it("with no records at all reports none", () => {
    const ctx = policy();
    const { state, at } = drifted(ctx);
    const record = buildSessionRecord(state, "user_stop", at + MIN, []);
    expect(record.summary.interventions).toBe(0);
    expect(record.summary.responses).toEqual({});
  });
});

describe("a check-in does not outlive the question it asked", () => {
  const cleared = (fx: readonly Effect[]): string[] =>
    fx.flatMap((e) => (e.type === "ClearNotification" ? [e.id] : []));

  it("is cleared when the session pauses", () => {
    const ctx = policy();
    const { state, at } = drifted(ctx);
    const done = deliverAndSettle(state, at + SEC, ctx);
    const paused = run(done.state, { kind: "command", command: { type: "session.pause", payload: {} } }, at + MIN, ctx);
    expect(cleared(paused.effects)).toContain(`fb.alert.${state.session.id}`);
  });

  it("is cleared when the user comes back, before the welcome", () => {
    const ctx = policy();
    const { state, at } = drifted(ctx);
    const done = deliverAndSettle(state, at + SEC, ctx);
    const relevant: Partial<ReduceContext> = {
      ...ctx,
      classify: () => ({ class: "RELEVANT", reason: "allowed_host", confidence: "high" }),
    };
    const seen = valid(run(done.state, seeing(at + 2 * SEC), at + 2 * SEC, relevant));
    const back = run(seen, { kind: "tick" }, at + 30 * SEC, relevant);
    const order = back.effects.map((e) => e.type);
    expect(cleared(back.effects)).toContain(`fb.alert.${state.session.id}`);
    expect(order.indexOf("ClearNotification")).toBeLessThan(order.indexOf("ShowRecovery"));
  });
});

describe("FR-I11 / BR-7 mute, and the mute-and-pause composite", () => {
  const mute = (payload: unknown): SessionInput => ({
    kind: "command",
    command: { type: "mute.set", payload },
  });

  it("mutes for the minutes asked, and unmutes on 0", () => {
    const st = started();
    const muted = valid(run(st, mute({ minutes: 15 }), T0 + MIN));
    expect(muted.policy.mutedUntil).toBe(T0 + MIN + 15 * MIN);
    expect(muted.session.state).toBe("ACTIVE");
    const off = valid(run(muted, mute({ minutes: 0 }), T0 + 2 * MIN));
    expect(off.policy.mutedUntil).toBeUndefined();
  });

  it("`-1` is the rest of the session, not for ever", () => {
    const st = started();
    const muted = valid(run(st, mute({ minutes: -1 }), T0 + MIN));
    expect(muted.policy.mutedUntil).toBe(T0 + 60 * MIN);
  });

  it("`-1` runs to the session's end however the session is extended (D-082b)", () => {
    // The defect: `mutedUntil` was a snapshot of `endsAt` taken at mute time, so
    // extending the session moved its end and left the quiet stopping short — while the
    // comment above the line claimed an extension did not shorten it.
    const st = started();
    const muted = valid(run(st, mute({ minutes: -1 }), T0 + MIN));
    expect(muted.policy.mutedUntil).toBe(T0 + 60 * MIN);
    const longer = valid(run(muted, cmd("session.extend", { minutes: 30 }), T0 + 2 * MIN));
    expect(longer.session.extensionsMin).toBe(30);
    expect(longer.policy.mutedUntil).toBe(T0 + 90 * MIN);
    // However it is extended: a second extension moves it again, not only the first.
    const longerStill = valid(run(longer, cmd("session.extend", { minutes: 15 }), T0 + 3 * MIN));
    expect(longerStill.policy.mutedUntil).toBe(T0 + 105 * MIN);
    // And it really is quiet out there: the policy reads this instant, so the check is
    // what a user would feel and not only what the field says.
    const prefs = defaultPreferences();
    expect(decideAlert(longerStill, prefs, T0 + 100 * MIN, { newId: () => "probe", channels: DAY15_CHANNELS })).toEqual(
      {
        kind: "silent",
        reason: "muted",
      },
    );
  });

  it("a timed mute is left alone by an extension", () => {
    // The re-pin is exact equality with the end before the extension, so a mute the user
    // gave a duration for is not stretched to the new end as well.
    const st = started();
    const muted = valid(run(st, mute({ minutes: 15 }), T0 + MIN));
    expect(muted.policy.mutedUntil).toBe(T0 + 16 * MIN);
    const longer = valid(run(muted, cmd("session.extend", { minutes: 30 }), T0 + 2 * MIN));
    expect(longer.policy.mutedUntil).toBe(T0 + 16 * MIN);
  });

  it("an extension with no mute set adds no mute", () => {
    const st = started();
    const longer = valid(run(st, cmd("session.extend", { minutes: 30 }), T0 + MIN));
    expect(longer.policy.mutedUntil).toBeUndefined();
  });

  it("`alsoPause` mutes and pauses in one pass, so neither can land without the other", () => {
    const st = started();
    const r = run(st, mute({ minutes: 60, alsoPause: true }), T0 + MIN);
    const next = valid(r);
    expect(next.policy.mutedUntil).toBe(T0 + MIN + 60 * MIN);
    expect(next.session.state).toBe("PAUSED");
    expect(next.session.pauses.at(-1)).toMatchObject({ from: T0 + MIN, kind: "pause" });
    expect(badge(r.effects)).toMatchObject({ text: "II" });
  });

  it("refuses a duration the preference does not offer, and changes nothing", () => {
    const st = started();
    for (const payload of [{ minutes: 7 }, { minutes: 15, alsoPause: "yes" }, { what: 1 }]) {
      const r = run(st, mute(payload), T0 + MIN);
      expect(r.error).toBeDefined();
      expect(r.state).toBe(st);
    }
  });

  it("with no session there is nothing to mute", () => {
    expect(run(null, mute({ minutes: 15 }), T0).error).toBe("invalid_state");
  });

  it("a muted session is left alone by the policy (§2.1: the user's choice comes first)", () => {
    const ctx = policy();
    const { state, at } = drifted(ctx);
    const muted = valid(run(state, mute({ minutes: 60 }), at, ctx));
    expect(deliveries(run(muted, { kind: "tick" }, at + SEC, ctx).effects)).toEqual([]);
  });
});

describe("§5 the limits, driven by a real sequence (AC-06)", () => {
  it("Strict climbs 1 → 2 → 3 and an episode gets three check-ins, never a fourth", () => {
    const ctx = policy({ cooldownMin: { gentle: 15, adaptive: 10, strict: 3 } });
    const { state, at } = drifted(ctx, "strict");
    const levels: number[] = [];
    const clamped: (number | undefined)[] = [];
    let current = state;
    let when = at + SEC;
    for (let i = 0; i < 5; i += 1) {
      const asked = run(current, { kind: "tick" }, when, ctx);
      const [fx] = deliveries(asked.effects);
      if (fx !== undefined) {
        levels.push(fx.level);
        clamped.push(fx.clampedFrom);
        const pending = valid(asked);
        current = valid(
          run(pending, { kind: "confirm", interventionId: fx.interventionId, outcome: "shown" }, when, ctx),
        );
      }
      when += 4 * MIN;
    }
    // The decided ladder, as `decidedLevel` gives it: the delivered level is clamped by
    // the shell's ceiling, but the decision is what the counter drives.
    expect(levels.length).toBe(3);
    // Every one of them is *delivered* at level 1 — this build has no sound and no
    // overlay — and the record of what Strict actually decided is `clampedFrom`, which
    // is the half of D-067 that must not be lost.
    expect(levels).toEqual([1, 1, 1]);
    expect(clamped).toEqual([undefined, 2, 3]);
    expect(current.policy.repeatsByEpisode[state.drift.episodeId ?? ""]).toBe(3);
    expect(current.policy.sessionCount).toBe(3);
  });

  it("never comes sooner than the cooldown, over an hour of ticks", () => {
    const ctx = policy({ cooldownMin: { gentle: 15, adaptive: 10, strict: 3 } });
    const { state, at } = drifted(ctx);
    let current = state;
    const times: number[] = [];
    for (let m = 0; m < 60; m += 1) {
      const when = at + m * MIN;
      const asked = run(current, { kind: "tick" }, when, ctx);
      const [fx] = deliveries(asked.effects);
      current = valid(asked);
      if (fx !== undefined) {
        times.push(when);
        current = valid(
          run(current, { kind: "confirm", interventionId: fx.interventionId, outcome: "shown" }, when, ctx),
        );
      }
    }
    expect(times.length).toBeGreaterThan(0);
    for (let i = 1; i < times.length; i += 1) {
      expect((times[i] ?? 0) - (times[i - 1] ?? 0)).toBeGreaterThanOrEqual(15 * MIN);
    }
    // FR-I7: one episode, three check-ins at most, whatever the hour allows.
    expect(times.length).toBeLessThanOrEqual(3);
  });

  it("`deliveredAt` is pruned to the hour on every write, so the hourly count stays honest", () => {
    const ctx = policy();
    const { state } = drifted(ctx);
    const old = state.policy.deliveredAt.length;
    expect(old).toBe(0);
    const stale: ActiveState = {
      ...state,
      policy: { ...state.policy, deliveredAt: [T0 - 90 * MIN, T0 - 30 * MIN] },
    };
    const at = T0 + 2 * MIN + DRIFT_SEC * SEC;
    const r = run(stale, { kind: "tick" }, at, ctx);
    const [fx] = deliveries(r.effects);
    expect(fx).toBeDefined();
    const settled = valid(
      run(valid(r), { kind: "confirm", interventionId: fx?.interventionId ?? "", outcome: "shown" }, at, ctx),
    );
    // The 90-minute-old entry is gone; the 30-minute-old one is still inside the window.
    expect(settled.policy.deliveredAt).toEqual([T0 - 30 * MIN, at]);
  });
});
