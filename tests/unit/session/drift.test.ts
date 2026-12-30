// DRIFT_SPEC §2–§5 and its acceptance table (§8): the drift evaluator, driven through
// the reducer on a fake clock. The tests say what the user did and when, and assert
// what the product decided; `drift.accumulatedMs` is read only where the spec gives it
// a meaning (§2), never as a stand-in for behaviour.
import { describe, expect, it } from "vitest";
import type { Classification, Observation } from "../../../src/core/observation";
import { evaluateDrift, onTaskDrift } from "../../../src/core/session/drift";
import { buildSnapshot } from "../../../src/core/session/snapshot";
import type { Effect, ReduceContext, SessionInput } from "../../../src/core/session/types";
import type { ActiveState, DriftPhase, RelevanceClass } from "../../../src/core/types";
import { cmd, MIN, run, started, T0, valid } from "./helpers";

const SEC = 1_000;
/** prefs defaults (DATA_MODEL §2): 90 s to drift, 20 s to recover. */
const DRIFT_SEC = 90;
const RECOVERY_SEC = 20;

type Kind = "relevant" | "irrelevant" | "uncertain" | "excluded" | "placeholder";

/** A class the *pinned* classifier returns, so each test names the class it means. */
const pinned: Record<Kind, Classification> = {
  relevant: { class: "RELEVANT", reason: "allowed_host", confidence: "high" },
  irrelevant: { class: "LIKELY_IRRELEVANT", reason: "distraction_rule", confidence: "high" },
  uncertain: { class: "UNCERTAIN", reason: "mixed_use_no_match", confidence: "low" },
  excluded: { class: "EXCLUDED", reason: "excluded", confidence: "high" },
  placeholder: { class: "UNCERTAIN", reason: "placeholder", confidence: "low" },
};

const HOSTLESS: Kind[] = ["excluded"];

const obs = (kind: Kind, at: number, tabId = 7): Observation => ({
  tabId,
  at,
  flags: { excluded: kind === "excluded", internal: false, placeholder: kind === "placeholder", ephemeral: false },
  volatile: { title: "a page" },
  ...(HOSTLESS.includes(kind) ? {} : { host: `${kind}.example.com` }),
});

const input = (kind: Kind, at: number, tabId = 7): SessionInput => ({ kind: "observation", obs: obs(kind, at, tabId) });

/** The reducer context with one class pinned, so a test's wording is its input. */
function withClass(kind: Kind, over: Partial<ReduceContext> = {}): Partial<ReduceContext> {
  return { classify: () => pinned[kind], ...over };
}

const recoveries = (fx: readonly Effect[]) =>
  fx.filter((e): e is Extract<Effect, { type: "ShowRecovery" }> => e.type === "ShowRecovery");

const clearedNotifications = (fx: readonly Effect[]): string[] =>
  fx.flatMap((e) => (e.type === "ClearNotification" ? [e.id] : []));

/** A session that is already DRIFTED, with the episode id the crossing minted. */
function drifted(): { state: ActiveState; at: number } {
  const st = started();
  const seen = valid(run(st, input("irrelevant", T0 + MIN), T0 + MIN, withClass("irrelevant")));
  const at = T0 + MIN + DRIFT_SEC * SEC;
  const state = valid(run(seen, { kind: "tick" }, at, withClass("irrelevant")));
  expect(state.drift.phase).toBe("DRIFTED");
  return { state, at };
}

describe("§3 the phases", () => {
  it("LIKELY_IRRELEVANT under ACTIVE_INPUT starts DRIFT_PENDING, and nothing else does", () => {
    const st = started();
    for (const kind of ["relevant", "uncertain", "excluded", "placeholder"] as const) {
      const r = valid(run(st, input(kind, T0 + MIN), T0 + MIN, withClass(kind)));
      // D-004: UNCERTAIN never starts drift on its own, and neither does a private page.
      expect(`${kind}:${r.drift.phase}`).toBe(`${kind}:ON_TASK`);
    }
    const drift = valid(run(st, input("irrelevant", T0 + MIN), T0 + MIN, withClass("irrelevant")));
    expect(drift.drift).toMatchObject({ phase: "DRIFT_PENDING", since: T0 + MIN, accumulatedMs: 0 });
    expect(drift.driftEpisodes).toBeUndefined();
  });

  it("DRIFT_PENDING → DRIFTED at the threshold opens one episode and counts it", () => {
    const st = valid(run(started(), input("irrelevant", T0), T0, withClass("irrelevant")));
    const early = valid(run(st, { kind: "tick" }, T0 + (DRIFT_SEC - 1) * SEC, withClass("irrelevant")));
    expect(early.drift.phase).toBe("DRIFT_PENDING");
    expect(early.driftEpisodes).toBeUndefined();
    const crossed = valid(run(early, { kind: "tick" }, T0 + DRIFT_SEC * SEC, withClass("irrelevant")));
    expect(crossed.drift.phase).toBe("DRIFTED");
    // The id comes from `ctx.newId()`; the test's generator restarts per call, so what
    // matters is that one exists and that the next transitions carry the same one.
    expect(crossed.drift.episodeId).toMatch(/^s\d+$/);
    expect(crossed.driftEpisodes).toBe(1);
    expect(crossed.recoveries).toBeUndefined();
  });

  it("DRIFT_PENDING → ON_TASK on RELEVANT, accumulator to 0", () => {
    const st = valid(run(started(), input("irrelevant", T0), T0, withClass("irrelevant")));
    const half = valid(run(st, { kind: "tick" }, T0 + 60 * SEC, withClass("irrelevant")));
    expect(half.drift.accumulatedMs).toBe(60 * SEC);
    const back = valid(run(half, input("relevant", T0 + 70 * SEC, 8), T0 + 70 * SEC, withClass("relevant")));
    expect(back.drift).toMatchObject({ phase: "ON_TASK", accumulatedMs: 0 });
    // And the 60 s already spent is gone: a fresh 90 s is needed (FR-C6 hysteresis).
    const again = valid(run(back, input("irrelevant", T0 + 80 * SEC), T0 + 80 * SEC, withClass("irrelevant")));
    const later = valid(run(again, { kind: "tick" }, T0 + 80 * SEC + 60 * SEC, withClass("irrelevant")));
    expect(later.drift.phase).toBe("DRIFT_PENDING");
  });

  it("DRIFTED → RECOVERING on RELEVANT, then → ON_TASK at the recovery threshold", () => {
    const { state, at } = drifted();
    const episodeId = state.drift.episodeId;
    const rec = valid(run(state, input("relevant", at + SEC, 8), at + SEC, withClass("relevant")));
    expect(rec.drift).toMatchObject({ phase: "RECOVERING", accumulatedMs: 0, episodeId });
    const short = valid(run(rec, { kind: "tick" }, at + SEC + (RECOVERY_SEC - 1) * SEC, withClass("relevant")));
    expect(short.drift.phase).toBe("RECOVERING");
    const done = run(short, { kind: "tick" }, at + SEC + RECOVERY_SEC * SEC, withClass("relevant"));
    const after = valid(done);
    expect(after.drift).toMatchObject({ phase: "ON_TASK", accumulatedMs: 0 });
    expect(after.drift.episodeId).toBeUndefined();
    expect(after.recoveries).toBe(1);
    expect(after.driftEpisodes).toBe(1);
    // §4: the effect carries the session and the episode, and no text.
    expect(recoveries(done.effects)).toEqual([
      { type: "ShowRecovery", sessionId: after.session.id, episodeId: episodeId as string },
    ]);
  });

  it("RECOVERING → DRIFTED keeps the SAME episode (D-044)", () => {
    const { state, at } = drifted();
    const episodeId = state.drift.episodeId;
    const rec = valid(run(state, input("relevant", at + SEC, 8), at + SEC, withClass("relevant")));
    const ten = at + 11 * SEC;
    const away = valid(run(rec, input("irrelevant", ten), ten, withClass("irrelevant")));
    expect(away.drift.phase).toBe("DRIFTED");
    expect(away.drift.episodeId).toBe(episodeId);
    // Coming back for ten seconds and leaving again is one drift, not two.
    expect(away.driftEpisodes).toBe(1);
    expect(away.recoveries).toBeUndefined();
  });

  it("the recovery accumulator starts again after a relapse", () => {
    const { state, at } = drifted();
    let st = valid(run(state, input("relevant", at + SEC, 8), at + SEC, withClass("relevant")));
    st = valid(run(st, input("irrelevant", at + 11 * SEC), at + 11 * SEC, withClass("irrelevant")));
    st = valid(run(st, input("relevant", at + 12 * SEC, 8), at + 12 * SEC, withClass("relevant")));
    // 10 s of the first visit must not count toward the second one's 20 s.
    const short = valid(run(st, { kind: "tick" }, at + 12 * SEC + 15 * SEC, withClass("relevant")));
    expect(short.drift.phase).toBe("RECOVERING");
    const done = valid(run(short, { kind: "tick" }, at + 12 * SEC + RECOVERY_SEC * SEC, withClass("relevant")));
    expect(done.drift.phase).toBe("ON_TASK");
  });
});

describe("§2 the counting rules, proven one at a time (FR-C6)", () => {
  // Each pauser gets 10 minutes in the middle of a drift and must cost the accumulator
  // nothing: "absence is not distraction" (D-006) and a page we do not look at cannot
  // be evidence about what the user is doing.
  const halfway = T0 + 45 * SEC;

  function drifting(): ActiveState {
    const st = valid(run(started(), input("irrelevant", T0), T0, withClass("irrelevant")));
    const half = valid(run(st, { kind: "tick" }, halfway, withClass("irrelevant")));
    expect(half.drift.accumulatedMs).toBe(45 * SEC);
    return half;
  }

  it.each([
    ["UNCERTAIN", "uncertain"],
    ["EXCLUDED", "excluded"],
    ["a placeholder title", "placeholder"],
  ] as const)("%s pauses the accumulator: it neither adds nor resets", (_label, kind) => {
    const half = drifting();
    const paused = valid(run(half, input(kind, halfway + SEC, 9), halfway + SEC, withClass(kind)));
    const waited = valid(run(paused, { kind: "tick" }, halfway + 10 * MIN, withClass(kind)));
    expect(waited.drift.phase).toBe("DRIFT_PENDING");
    expect(waited.drift.accumulatedMs).toBe(45 * SEC + SEC); // only the irrelevant second
    // And it did not reset either: 44 more seconds of irrelevant time is enough.
    const back = valid(
      run(waited, input("irrelevant", halfway + 10 * MIN, 7), halfway + 10 * MIN, withClass("irrelevant")),
    );
    const after = valid(run(back, { kind: "tick" }, halfway + 10 * MIN + 44 * SEC, withClass("irrelevant")));
    expect(after.drift.phase).toBe("DRIFTED");
  });

  it.each([
    ["idle", { kind: "idle", state: "idle" } as const],
    ["locked", { kind: "idle", state: "locked" } as const],
    ["browser unfocused", { kind: "focus", focused: false } as const],
  ])("%s pauses the accumulator while the irrelevant tab stays open", (_label, signal) => {
    const half = drifting();
    const away = valid(run(half, { ...signal, at: halfway }, halfway, withClass("irrelevant")));
    // Nine minutes of absence: under the auto-pause rules for idle (30 min) and
    // locked (10 min), so the session is still ACTIVE and only the accumulator is tested.
    const waited = valid(run(away, { kind: "tick" }, halfway + 9 * MIN, withClass("irrelevant")));
    expect(waited.session.state).toBe("ACTIVE");
    expect(waited.drift.phase).toBe("DRIFT_PENDING");
    expect(waited.drift.accumulatedMs).toBe(45 * SEC);
    const back =
      signal.kind === "idle"
        ? valid(
            run(
              waited,
              { kind: "idle", state: "active", at: halfway + 9 * MIN },
              halfway + 9 * MIN,
              withClass("irrelevant"),
            ),
          )
        : valid(
            run(
              waited,
              { kind: "focus", focused: true, at: halfway + 9 * MIN },
              halfway + 9 * MIN,
              withClass("irrelevant"),
            ),
          );
    expect(back.drift.accumulatedMs).toBe(45 * SEC);
    const after = valid(run(back, { kind: "tick" }, halfway + 9 * MIN + 45 * SEC, withClass("irrelevant")));
    expect(after.drift.phase).toBe("DRIFTED");
  });

  it("no open context at all pauses it", () => {
    const half = drifting();
    const noContext: ActiveState = { ...half };
    delete noContext.current;
    const waited = valid(run(noContext, { kind: "tick" }, halfway + 10 * MIN, withClass("irrelevant")));
    expect(waited.drift.accumulatedMs).toBe(45 * SEC);
    expect(waited.drift.phase).toBe("DRIFT_PENDING");
  });

  it("RELEVANT time under suspended attention does not count toward recovery either (D-044)", () => {
    const { state, at } = drifted();
    const rec = valid(run(state, input("relevant", at + SEC, 8), at + SEC, withClass("relevant")));
    const gone = valid(
      run(rec, { kind: "idle", state: "idle", at: at + 2 * SEC }, at + 2 * SEC, withClass("relevant")),
    );
    const waited = run(gone, { kind: "tick" }, at + 2 * SEC + 10 * MIN, withClass("relevant"));
    const after = valid(waited);
    // No recovery is announced to an empty chair.
    expect(after.drift.phase).toBe("RECOVERING");
    expect(after.recoveries).toBeUndefined();
    expect(recoveries(waited.effects)).toEqual([]);
    // It resumes on return, from where it paused: 1 s was banked, 19 s are left.
    const home = valid(
      run(
        after,
        { kind: "idle", state: "active", at: at + 2 * SEC + 10 * MIN },
        at + 2 * SEC + 10 * MIN,
        withClass("relevant"),
      ),
    );
    const nearly = valid(run(home, { kind: "tick" }, at + 2 * SEC + 10 * MIN + 18 * SEC, withClass("relevant")));
    expect(nearly.drift.phase).toBe("RECOVERING");
    const done = valid(run(nearly, { kind: "tick" }, at + 2 * SEC + 10 * MIN + 19 * SEC, withClass("relevant")));
    expect(done.drift.phase).toBe("ON_TASK");
    expect(done.recoveries).toBe(1);
  });
});

describe("AC-23: a peek is not drift", () => {
  it("a 10 s look at an irrelevant tab comes to nothing", () => {
    let st = started();
    // The user is working, looks away for ten seconds, and comes back.
    st = valid(run(st, input("relevant", T0 + MIN, 7), T0 + MIN, withClass("relevant")));
    st = valid(run(st, input("irrelevant", T0 + MIN + 5 * SEC, 9), T0 + MIN + 5 * SEC, withClass("irrelevant")));
    st = valid(run(st, { kind: "tick" }, T0 + MIN + 10 * SEC, withClass("irrelevant")));
    st = valid(run(st, input("relevant", T0 + MIN + 15 * SEC, 7), T0 + MIN + 15 * SEC, withClass("relevant")));
    expect(st.drift.phase).toBe("ON_TASK");
    expect(st.driftEpisodes).toBeUndefined();
  });

  it("flipping every 15 s for ten minutes never reaches DRIFTED", () => {
    let st = started();
    const phases = new Set<DriftPhase>();
    const fx: Effect[] = [];
    for (let i = 0; i < 40; i++) {
      const at = T0 + i * 15 * SEC;
      const kind: Kind = i % 2 === 0 ? "irrelevant" : "relevant";
      // A tick lands between the switches too: the alarm fires every 30 s.
      const r = run(st, input(kind, at, kind === "relevant" ? 7 : 9), at, withClass(kind));
      st = valid(r);
      fx.push(...r.effects);
      const t = run(st, { kind: "tick" }, at + 14 * SEC, withClass(kind));
      st = valid(t);
      fx.push(...t.effects);
      phases.add(st.drift.phase);
    }
    expect([...phases].sort()).toEqual(["DRIFT_PENDING", "ON_TASK"]);
    expect(st.driftEpisodes).toBeUndefined();
    expect(st.recoveries).toBeUndefined();
    expect(recoveries(fx)).toEqual([]);
    // Ten minutes really did pass.
    expect(st.lastSeenAt - T0).toBeGreaterThanOrEqual(10 * MIN - 15 * SEC);
  });

  it("but staying put does reach it: the peek test is not vacuous", () => {
    let st = valid(run(started(), input("irrelevant", T0), T0, withClass("irrelevant")));
    for (let i = 1; i <= 4; i++) st = valid(run(st, { kind: "tick" }, T0 + i * 30 * SEC, withClass("irrelevant")));
    expect(st.drift.phase).toBe("DRIFTED");
    expect(st.driftEpisodes).toBe(1);
  });
});

describe("the tick path and the observation path agree (§3, §8)", () => {
  it("the same elapsed irrelevant time reaches the same state either way", () => {
    const start = valid(run(started(), input("irrelevant", T0), T0, withClass("irrelevant")));
    const at = T0 + DRIFT_SEC * SEC;
    // (a) the threshold is crossed by a tick.
    const byTick = valid(run(start, { kind: "tick" }, at, withClass("irrelevant")));
    // (b) it is crossed by a *repeat* observation of the same context (an SW restart).
    const byObs = valid(run(start, input("irrelevant", at), at, withClass("irrelevant")));
    expect(byObs.drift).toEqual(byTick.drift);
    expect(byObs.driftEpisodes).toBe(byTick.driftEpisodes);
    // (c) and by a context change, which settles the leaving context the same way.
    const byChange = valid(run(start, input("irrelevant", at, 9), at, withClass("irrelevant")));
    expect(byChange.drift.phase).toBe(byTick.drift.phase);
    expect(byChange.drift.accumulatedMs).toBe(byTick.drift.accumulatedMs);
    expect(byChange.driftEpisodes).toBe(byTick.driftEpisodes);
  });

  it("an attention change crossing the threshold agrees with a tick", () => {
    const start = valid(run(started(), input("irrelevant", T0), T0, withClass("irrelevant")));
    const at = T0 + DRIFT_SEC * SEC;
    const byTick = valid(run(start, { kind: "tick" }, at, withClass("irrelevant")));
    // The interval that is ending was ACTIVE_INPUT and irrelevant, so it is charged,
    // and only then does the new attention apply.
    const byIdle = valid(run(start, { kind: "idle", state: "idle", at }, at, withClass("irrelevant")));
    expect(byIdle.drift.phase).toBe(byTick.drift.phase);
    expect(byIdle.driftEpisodes).toBe(byTick.driftEpisodes);
  });
});

describe("§3 pause, break, resume and session end", () => {
  it("a pause settles at the pause's own time and closes the episode", () => {
    const st = valid(run(started(), input("irrelevant", T0), T0, withClass("irrelevant")));
    // 95 s of irrelevant time, charged at the pause. A manual pause's `from` *is* `now`
    // (the user clicked it now), so this does not prove that the settle uses `from`
    // rather than `ctx.at` — the two are the same number here, and the earlier comment
    // claiming otherwise was false. The paths where they really differ are the ENDING
    // close after a browser-closed gap ("a session that ended while the browser was
    // closed" below) and the absence auto-pause, whose own test is next; an
    // `auto_absent` pause can only ever leave an absent context, because the validator
    // ties `absentSince` to IDLE/LOCKED, so no accumulation can straddle it.
    const r = run(st, cmd("session.pause"), T0 + 95 * SEC, withClass("irrelevant"));
    const paused = valid(r);
    expect(paused.session.state).toBe("PAUSED");
    expect(paused.drift).toMatchObject({ phase: "ON_TASK", accumulatedMs: 0 });
    expect(paused.drift.episodeId).toBeUndefined();
    // The drift the user really had before pausing is still counted.
    expect(paused.driftEpisodes).toBe(1);
  });

  it("an absence auto-pause settles at its back-dated time, and an absence charges nothing", () => {
    // The pause's `from` is `absentSince`, half an hour before `now`. The context being
    // left is IDLE, so that half hour is not drift evidence (D-006) however it is
    // charged — and the episode the user really had before going idle is still counted.
    const seen = valid(run(started(), input("irrelevant", T0), T0, withClass("irrelevant")));
    const drifted90 = valid(run(seen, { kind: "tick" }, T0 + DRIFT_SEC * SEC, withClass("irrelevant")));
    expect(drifted90.drift.phase).toBe("DRIFTED");
    const idleAt = T0 + 2 * MIN;
    const gone = valid(run(drifted90, { kind: "idle", state: "idle", at: idleAt }, idleAt, withClass("irrelevant")));
    expect(gone.absentSince).toBe(idleAt);
    const r = run(gone, { kind: "tick" }, idleAt + 31 * MIN, withClass("irrelevant"));
    const paused = valid(r);
    expect(paused.session.state).toBe("PAUSED");
    const pause = paused.session.pauses.at(-1);
    expect(pause?.kind).toBe("auto_absent");
    expect(pause?.from).toBe(idleAt); // back-dated, not `now`
    expect(paused.drift).toMatchObject({ phase: "ON_TASK", accumulatedMs: 0 });
    expect(paused.driftEpisodes).toBe(1); // the one before the absence, and only that one
    // Review M2: nothing is announced into an absence, and the stale acknowledgement goes.
    expect(recoveries(r.effects)).toEqual([]);
    expect(clearedNotifications(r.effects)).toContain(`fb.recovery.${paused.session.id}`);
  });

  it("a pause one second early counts no episode", () => {
    const st = valid(run(started(), input("irrelevant", T0), T0, withClass("irrelevant")));
    const paused = valid(run(st, cmd("session.pause"), T0 + (DRIFT_SEC - 1) * SEC, withClass("irrelevant")));
    expect(paused.driftEpisodes).toBeUndefined();
    expect(paused.drift.phase).toBe("ON_TASK");
  });

  it("a break and a resume leave ON_TASK with no episode", () => {
    const { state, at } = drifted();
    const onBreak = valid(run(state, cmd("break.start", { minutes: 5 }), at + SEC, withClass("irrelevant")));
    expect(onBreak.drift).toMatchObject({ phase: "ON_TASK", accumulatedMs: 0 });
    expect(onBreak.drift.episodeId).toBeUndefined();
    expect(onBreak.driftEpisodes).toBe(1);
    const back = valid(run(onBreak, cmd("break.end"), at + 6 * MIN, withClass("relevant")));
    expect(back.drift).toMatchObject({ phase: "ON_TASK", accumulatedMs: 0 });
    expect(back.recoveries).toBeUndefined();
  });

  it("session end settles and closes the episode, and announces nothing", () => {
    const { state, at } = drifted();
    const rec = valid(run(state, input("relevant", at + SEC, 8), at + SEC, withClass("relevant")));
    // The recovery completes exactly as the session is stopped.
    const r = run(rec, cmd("session.stop"), at + SEC + RECOVERY_SEC * SEC, withClass("relevant"));
    const ended = valid(r);
    expect(ended.session.state).toBe("ENDING");
    expect(ended.recoveries).toBe(1); // the summary still learns about it
    expect(ended.drift).toMatchObject({ phase: "ON_TASK", accumulatedMs: 0 });
    // ENDING clears every fb.* notification in this same input, so no acknowledgement
    // is shown: the summary screen is the acknowledgement there.
    expect(recoveries(r.effects)).toEqual([]);
  });

  // ---- review M2: an acknowledgement is for someone who is here ----

  it("a recovery that completes as the user goes idle is counted but not announced", () => {
    const { state, at } = drifted();
    // Back on a relevant page, then they walk away. The idle event is back-dated to the
    // start of the idle run, so the settle credits more than the 20 s recovery needs:
    // the episode closes, and there is nobody to greet.
    const rec = valid(run(state, input("relevant", at + SEC, 8), at + SEC, withClass("relevant")));
    const idleAt = at + SEC + 2 * MIN;
    const r = run(rec, { kind: "idle", state: "idle", at: idleAt }, idleAt + 30 * SEC, withClass("relevant"));
    const gone = valid(r);
    expect(gone.recoveries).toBe(1); // the counter, and so Day 13's summary, still knows
    expect(gone.drift.phase).toBe("ON_TASK");
    expect(recoveries(r.effects)).toEqual([]);
  });

  it("a recovery that completes as the session is paused is counted but not announced", () => {
    const { state, at } = drifted();
    const rec = valid(run(state, input("relevant", at + SEC, 8), at + SEC, withClass("relevant")));
    const r = run(rec, cmd("session.pause"), at + SEC + RECOVERY_SEC * SEC, withClass("relevant"));
    const paused = valid(r);
    expect(paused.recoveries).toBe(1);
    expect(recoveries(r.effects)).toEqual([]);
    expect(clearedNotifications(r.effects)).toContain(`fb.recovery.${paused.session.id}`);
  });

  it("a recovery that completes as a break starts is counted but not announced", () => {
    const { state, at } = drifted();
    const rec = valid(run(state, input("relevant", at + SEC, 8), at + SEC, withClass("relevant")));
    const r = run(rec, cmd("break.start", { minutes: 5 }), at + SEC + RECOVERY_SEC * SEC, withClass("relevant"));
    const onBreak = valid(r);
    expect(onBreak.recoveries).toBe(1);
    expect(recoveries(r.effects)).toEqual([]);
    expect(clearedNotifications(r.effects)).toContain(`fb.recovery.${onBreak.session.id}`);
  });

  it("but a recovery while the user is present and working is announced", () => {
    // The control for the three above: suppression is about absence, not about recoveries.
    const { state, at } = drifted();
    const rec = valid(run(state, input("relevant", at + SEC, 8), at + SEC, withClass("relevant")));
    const r = run(rec, { kind: "tick" }, at + SEC + RECOVERY_SEC * SEC, withClass("relevant"));
    expect(recoveries(r.effects)).toHaveLength(1);
    expect(valid(r).recoveries).toBe(1);
  });

  it("an unfocused window still announces: the user is at the machine (D-044)", () => {
    const { state, at } = drifted();
    const rec = valid(run(state, input("relevant", at + SEC, 8), at + SEC, withClass("relevant")));
    const focusAt = at + SEC + RECOVERY_SEC * SEC;
    const r = run(rec, { kind: "focus", focused: false, at: focusAt }, focusAt, withClass("relevant"));
    expect(recoveries(r.effects)).toHaveLength(1);
  });

  it("a browser-closed gap is not drift evidence (D-006)", () => {
    const st = valid(run(started(), input("irrelevant", T0), T0, withClass("irrelevant")));
    const half = valid(run(st, { kind: "tick" }, T0 + 60 * SEC, withClass("irrelevant")));
    // Chrome was shut for five minutes with the irrelevant tab open.
    const boot = valid(run({ ...half, lastSeenAt: T0 + 60 * SEC }, { kind: "startup" }, T0 + 6 * MIN));
    expect(boot.awayMs).toBe(5 * MIN);
    expect(boot.drift).toMatchObject({ phase: "ON_TASK", accumulatedMs: 0 });
    expect(boot.driftEpisodes).toBeUndefined();
  });
});

describe("§3 the thresholds come from preferences", () => {
  it("a 60 s threshold drifts at 60 s and a 120 s recovery needs 120 s", () => {
    const over = { driftThresholdSec: 60, recoveryThresholdSec: 120 };
    const st = valid(run(started(), input("irrelevant", T0), T0, withClass("irrelevant", over)));
    const early = valid(run(st, { kind: "tick" }, T0 + 59 * SEC, withClass("irrelevant", over)));
    expect(early.drift.phase).toBe("DRIFT_PENDING");
    const drift = valid(run(early, { kind: "tick" }, T0 + 60 * SEC, withClass("irrelevant", over)));
    expect(drift.drift.phase).toBe("DRIFTED");
    const rec = valid(run(drift, input("relevant", T0 + 61 * SEC, 8), T0 + 61 * SEC, withClass("relevant", over)));
    const short = valid(run(rec, { kind: "tick" }, T0 + 61 * SEC + 119 * SEC, withClass("relevant", over)));
    expect(short.drift.phase).toBe("RECOVERING");
    const done = valid(run(short, { kind: "tick" }, T0 + 61 * SEC + 120 * SEC, withClass("relevant", over)));
    expect(done.drift.phase).toBe("ON_TASK");
    expect(done.recoveries).toBe(1);
  });
});

describe("§5 the counters are optional", () => {
  it("absent reads as 0 and only appears once something happened", () => {
    const st = started();
    expect(st.driftEpisodes).toBeUndefined();
    expect(st.recoveries).toBeUndefined();
    expect(Object.keys(st)).not.toContain("driftEpisodes");
    const first = drifted();
    expect(first.state.driftEpisodes).toBe(1);
    // A second episode counts on top of the first. Times are explicit: `lastSeenAt` is
    // refreshed at most once a minute, so it is not a clock.
    const t1 = first.at + SEC;
    const back = valid(run(first.state, input("relevant", t1, 8), t1, withClass("relevant")));
    const t2 = t1 + RECOVERY_SEC * SEC;
    const done = valid(run(back, { kind: "tick" }, t2, withClass("relevant")));
    expect(done.recoveries).toBe(1);
    const t3 = t2 + SEC;
    const away = valid(run(done, input("irrelevant", t3), t3, withClass("irrelevant")));
    const second = valid(run(away, { kind: "tick" }, t3 + DRIFT_SEC * SEC, withClass("irrelevant")));
    expect(second.driftEpisodes).toBe(2);
    expect(second.recoveries).toBe(1);
  });
});

describe("the evaluator itself (states only a stored record can hold)", () => {
  const t = { driftMs: DRIFT_SEC * SEC, recoveryMs: RECOVERY_SEC * SEC };
  const ctxOf = (cls: RelevanceClass) => ({
    class: cls,
    reason: "allowed_host" as const,
    attention: "ACTIVE_INPUT" as const,
  });

  it("keeps the state identical when nothing moved, so nothing is written", () => {
    const drift = onTaskDrift(T0);
    const r = evaluateDrift(drift, ctxOf("RELEVANT"), ctxOf("RELEVANT"), T0 + 10 * MIN, t, () => "nope");
    expect(r.drift).toBe(drift);
    expect(r.opened).toBe(0);
    expect(r.recovered).toBe(false);
  });

  it("charges an ON_TASK record whose open context is already irrelevant (a Day 11 record)", () => {
    // Day 11 wrote `phase: ON_TASK` whatever the page was, because no evaluator existed.
    const stale = { phase: "ON_TASK" as const, since: T0, accumulatedMs: 0 };
    const r = evaluateDrift(stale, ctxOf("LIKELY_IRRELEVANT"), ctxOf("LIKELY_IRRELEVANT"), T0 + 2 * MIN, t, () => "e1");
    expect(r.drift).toMatchObject({ phase: "DRIFTED", episodeId: "e1" });
    expect(r.opened).toBe(1);
  });

  it("mints an id for a DRIFTED record that has none, and counts it once", () => {
    const broken = { phase: "DRIFTED" as const, since: T0, accumulatedMs: DRIFT_SEC * SEC };
    const r = evaluateDrift(broken, ctxOf("LIKELY_IRRELEVANT"), ctxOf("RELEVANT"), T0 + SEC, t, () => "e2");
    expect(r.drift).toMatchObject({ phase: "RECOVERING", episodeId: "e2" });
    expect(r.opened).toBe(1);
    // And the recovery that follows can name the episode it closed.
    const done = evaluateDrift(
      r.drift,
      ctxOf("RELEVANT"),
      ctxOf("RELEVANT"),
      T0 + SEC + RECOVERY_SEC * SEC,
      t,
      () => "e3",
    );
    expect(done).toMatchObject({ recovered: true, episodeId: "e2", opened: 0 });
  });

  it("pauses on a placeholder reason whatever class it carries", () => {
    // The rule is stated on the **reason**, not on the class the classifier derives
    // from it (CLASSIFIER_SPEC step 3 always yields UNCERTAIN today). A later change to
    // that step must not quietly turn "the page has not told us what it is yet" into
    // evidence, so the rule is tested on its own.
    const placeholder = (cls: RelevanceClass) => ({
      class: cls,
      reason: "placeholder" as const,
      attention: "ACTIVE_INPUT" as const,
    });
    const pending = { phase: "DRIFT_PENDING" as const, since: T0, accumulatedMs: 30 * SEC };
    const irr = evaluateDrift(
      pending,
      placeholder("LIKELY_IRRELEVANT"),
      placeholder("LIKELY_IRRELEVANT"),
      T0 + 5 * MIN,
      t,
      () => "no",
    );
    expect(irr.drift.accumulatedMs).toBe(30 * SEC);
    expect(irr.drift.phase).toBe("DRIFT_PENDING");
    // And it does not reset the accumulator either.
    const rel = evaluateDrift(pending, placeholder("RELEVANT"), placeholder("RELEVANT"), T0 + 5 * MIN, t, () => "no");
    expect(rel.drift.accumulatedMs).toBe(30 * SEC);
    expect(rel.drift.phase).toBe("DRIFT_PENDING");
    // It does not start drift from ON_TASK, and it does not finish a recovery.
    const onTask = evaluateDrift(onTaskDrift(T0), undefined, placeholder("LIKELY_IRRELEVANT"), T0 + MIN, t, () => "no");
    expect(onTask.drift.phase).toBe("ON_TASK");
    const rec = { phase: "RECOVERING" as const, since: T0, accumulatedMs: 0, episodeId: "e1" };
    const still = evaluateDrift(rec, placeholder("RELEVANT"), placeholder("RELEVANT"), T0 + 5 * MIN, t, () => "no");
    expect(still.recovered).toBe(false);
    expect(still.drift.phase).toBe("RECOVERING");
  });

  it("never charges a negative interval when a clock goes backwards", () => {
    const drift = { phase: "DRIFT_PENDING" as const, since: T0 + MIN, accumulatedMs: 10 * SEC };
    const r = evaluateDrift(drift, ctxOf("LIKELY_IRRELEVANT"), ctxOf("LIKELY_IRRELEVANT"), T0, t, () => "e");
    expect(r.drift.accumulatedMs).toBe(10 * SEC);
    expect(r.drift.since).toBe(T0 + MIN);
  });

  it("a paused context entering RECOVERING-to-DRIFTED resets the accumulator to the crossing value", () => {
    const rec = { phase: "RECOVERING" as const, since: T0, accumulatedMs: 10 * SEC, episodeId: "e9" };
    // Leaving an EXCLUDED page (paused) and entering an irrelevant one.
    const leaving = { class: "EXCLUDED" as const, reason: "excluded" as const, attention: "ACTIVE_INPUT" as const };
    const r = evaluateDrift(rec, leaving, ctxOf("LIKELY_IRRELEVANT"), T0 + MIN, t, () => "no");
    expect(r.drift).toEqual({ phase: "DRIFTED", since: T0 + MIN, accumulatedMs: t.driftMs, episodeId: "e9" });
    expect(r.opened).toBe(0);
  });
});

/**
 * D-061, found by the Day 14 scripted study session: the engine's state reached DRIFTED
 * while `ui.snapshot` still said `on_task`, so the panel — which reads nothing else —
 * showed "On task" through the whole drift. DRIFT_SPEC §1.1 names the panel and the badge
 * as the visible consequences of DRIFTED, and NEITHER was wired: `present.ts` badges "ON"
 * for every ACTIVE session and has no drift branch, so a drift changed nothing the user
 * could see in any surface (review defect 7). These tests pin the
 * publish to the two inputs that can move a phase without a command: a tick and an
 * observation.
 */
describe("a drift the user can see (D-061)", () => {
  const publishes = (fx: readonly Effect[]) => fx.filter((e) => e.type === "PublishSnapshot").length;

  it("a tick that crosses the drift floor publishes the snapshot, and it says drifted", () => {
    const st = started();
    const seen = valid(run(st, input("irrelevant", T0 + MIN), T0 + MIN, withClass("irrelevant")));
    const crossing = run(seen, { kind: "tick" }, T0 + MIN + DRIFT_SEC * SEC, withClass("irrelevant"));
    const state = valid(crossing);
    expect(state.drift.phase).toBe("DRIFTED");
    expect(publishes(crossing.effects)).toBeGreaterThan(0);
    // The publish is only worth anything if what it would publish carries the phase.
    expect(buildSnapshot(state, [], undefined, T0 + MIN + DRIFT_SEC * SEC).session?.status).toBe("drifted");
  });

  it("an observation that opens the drift publishes it, and the panel's status is drift_pending", () => {
    const st = started();
    const leaving = run(st, input("irrelevant", T0 + MIN), T0 + MIN, withClass("irrelevant"));
    const state = valid(leaving);
    expect(state.drift.phase).toBe("DRIFT_PENDING");
    expect(publishes(leaving.effects)).toBeGreaterThan(0);
    expect(buildSnapshot(state, [], undefined, T0 + MIN).session?.status).toBe("drift_pending");
  });

  it("the recovery back to ON_TASK is published too, not only announced", () => {
    const { state, at } = drifted();
    const back = run(state, input("relevant", at + SEC), at + SEC, withClass("relevant"));
    expect(publishes(back.effects)).toBeGreaterThan(0);
    const done = run(valid(back), { kind: "tick" }, at + SEC + RECOVERY_SEC * SEC, withClass("relevant"));
    expect(valid(done).drift.phase).toBe("ON_TASK");
    expect(publishes(done.effects)).toBeGreaterThan(0);
  });

  it("an EXCLUDED page the user opens is published as `excluded`, with no drift at all", () => {
    const st = started();
    const r = run(st, input("excluded", T0 + MIN), T0 + MIN, withClass("excluded"));
    const state = valid(r);
    expect(state.drift.phase).toBe("ON_TASK");
    expect(publishes(r.effects)).toBeGreaterThan(0);
    expect(buildSnapshot(state, [], undefined, T0 + MIN).session?.status).toBe("excluded");
  });
});
