/**
 * ALERT_SPEC §3 (the ladder and the modes) and §5.1 (the fatigue limits), plus the
 * clamp of §0/D-067.
 *
 * The tests state what the policy is given and assert the decision it returns, including
 * the reason for every silence (§1.2). Where a rule has a numeric edge, both sides of the
 * edge are asserted — a test that only ever checks the inside of a cooldown passes on a
 * product whose cooldown never ends.
 */
import { describe, expect, it } from "vitest";
import {
  COOLDOWN_FLOOR_MIN,
  DELIVERABLE_LEVEL_TODAY,
  HARD_MAX_PER_HOUR,
  HOUR_MS,
  MAX_REPEATS_PER_EPISODE,
  cooldownMs,
  decideAlert,
  decidedLevel,
  deliverableCeiling,
  deliveriesInLastHour,
  hourlyLimit,
  ladderCapped,
  sessionLimit,
} from "../../../src/core/policy";
import type { AlertDecision } from "../../../src/core/policy";
import type { ActiveState, Mode, Preferences } from "../../../src/core/types";
import { EPISODE, MIN, SEC, T0, ids, pending, prefs, state } from "./helpers";

const NOW = T0 + 30 * MIN;
const MODES: readonly Mode[] = ["gentle", "adaptive", "strict"];

function decide(st: ActiveState, p: Preferences = prefs(), now = NOW, maxLevel?: 1 | 2 | 3): AlertDecision {
  return decideAlert(st, p, now, { newId: ids().newId, ...(maxLevel !== undefined && { maxLevel }) });
}

/** The `deliver` branch, or a failure that says what came back instead. */
function delivered(d: AlertDecision): Extract<AlertDecision, { kind: "deliver" }> {
  if (d.kind !== "deliver") throw new Error(`expected a delivery, got silence: ${d.reason}`);
  return d;
}

describe("§2 the shape of a decision", () => {
  it("delivers with the episode's id, the caller's intervention id and repeat 0 for a first alert", () => {
    const gen = ids("x");
    const d = decideAlert(state(), prefs(), NOW, { newId: gen.newId });
    expect(d).toEqual({ kind: "deliver", level: 1, interventionId: "x1", episodeId: EPISODE, repeat: 0 });
    expect(gen.count(), "exactly one id is minted per delivery").toBe(1);
  });

  it("mints no id when it stays silent", () => {
    const gen = ids("x");
    const d = decideAlert(state({ phase: "ON_TASK" }), prefs(), NOW, { newId: gen.newId });
    expect(d.kind).toBe("silent");
    expect(gen.count()).toBe(0);
  });

  it("does not mutate the state it was given", () => {
    const st = state({ policy: { sessionCount: 2, deliveredAt: [NOW - 10 * MIN] } });
    const before = JSON.stringify(st);
    decide(st);
    expect(JSON.stringify(st)).toBe(before);
  });

  it("is deterministic: the same inputs give the same decision", () => {
    const st = state({ mode: "strict", policy: { repeatsByEpisode: { [EPISODE]: 1 } } });
    const a = decideAlert(st, prefs(), NOW, { newId: () => "fixed" });
    const b = decideAlert(st, prefs(), NOW, { newId: () => "fixed" });
    expect(a).toEqual(b);
  });
});

describe("§2.1 not_active and muted — the user's own choices", () => {
  it.each(["PAUSED", "ON_BREAK", "ENDING"] as const)("%s is not_active", (sessionState) => {
    expect(decide(state({ sessionState }))).toEqual({ kind: "silent", reason: "not_active" });
  });

  it("an ACTIVE record that carries an end instant is still not_active", () => {
    const st = state({ ending: { endReason: "time_up", endedAt: NOW } });
    expect(decide(st)).toEqual({ kind: "silent", reason: "not_active" });
  });

  it("mute silences while it lasts and stops silencing the moment it expires", () => {
    const until = NOW + 5 * MIN;
    const st = state({ policy: { mutedUntil: until } });
    expect(decide(st, prefs(), until - 1)).toEqual({ kind: "silent", reason: "muted" });
    // `mutedUntil` is an instant, not a duration: at it, the mute is over.
    expect(decide(st, prefs(), until).kind).toBe("deliver");
    expect(decide(st, prefs(), until + 1).kind).toBe("deliver");
  });
});

describe("§2.1 not_drifted and already_pending", () => {
  it.each(["ON_TASK", "DRIFT_PENDING", "RECOVERING"] as const)("%s alerts nothing", (phase) => {
    expect(decide(state({ phase }))).toEqual({ kind: "silent", reason: "not_drifted" });
  });

  it("DRIFTED without an episode id alerts nothing rather than starting an uncountable conversation", () => {
    // session/drift.ts `repair()` makes this unreachable from the reducer; a hand-edited
    // or pre-Day-12 record can still hold it, and there would be no key for the repeat
    // count, so an alert here could repeat without end.
    const st = state({ episodeId: null });
    expect(st.drift.episodeId).toBeUndefined();
    expect(decide(st)).toEqual({ kind: "silent", reason: "not_drifted" });
  });

  it("an intervention already in flight alerts nothing", () => {
    expect(decide(state({ pending: pending() }))).toEqual({ kind: "silent", reason: "already_pending" });
  });

  it("a pending intervention from another episode still blocks: one conversation at a time", () => {
    const st = state({ pending: pending({ episodeId: "ep0", interventionId: "iv9" }) });
    expect(decide(st)).toEqual({ kind: "silent", reason: "already_pending" });
  });
});

describe("§3 the ladder, per mode", () => {
  it("Gentle delivers level 1 and never escalates, however many repeats the episode has had", () => {
    for (let r = 0; r <= MAX_REPEATS_PER_EPISODE; r += 1) {
      const st = state({ mode: "gentle", policy: { repeatsByEpisode: { [EPISODE]: r } } });
      const d = delivered(decide(st));
      expect(d.level, `repeat ${r}`).toBe(1);
      expect(d.repeat).toBe(r);
      expect(d.clampedFrom, "nothing to clamp: level 1 is deliverable today").toBeUndefined();
    }
  });

  it("Adaptive behaves as Gentle today (D-071), not as Strict", () => {
    for (let r = 0; r <= MAX_REPEATS_PER_EPISODE; r += 1) {
      expect(decidedLevel("adaptive", r), `repeat ${r}`).toBe(1);
      expect(decidedLevel("adaptive", r)).toBe(decidedLevel("gentle", r));
    }
    // Pinned against Strict, so an implementation that quietly groups adaptive with
    // strict (the other plausible reading of FR-I4) fails here.
    expect(decidedLevel("adaptive", 1)).not.toBe(decidedLevel("strict", 1));
  });

  it("Strict escalates one level per repeat within the episode and stops at 3", () => {
    expect([0, 1, 2, 3, 4].map((r) => decidedLevel("strict", r))).toEqual([1, 2, 3, 3, 3]);
  });

  it("Strict's escalation is keyed to *this* episode's repeats, not the session's count", () => {
    const st = state({
      mode: "strict",
      policy: { repeatsByEpisode: { [EPISODE]: 0, other: 2 }, sessionCount: 5 },
    });
    const d = delivered(decide(st));
    expect(d.repeat, "this episode has had none").toBe(0);
    expect(d.level).toBe(1);
    expect(d.clampedFrom, "the first rung is level 1, so there is nothing to clamp").toBeUndefined();
  });

  it.each(MODES)("%s starts its episode at level 1", (mode) => {
    expect(decidedLevel(mode, 0)).toBe(1);
  });
});

describe("§0/D-067 the clamp", () => {
  const strictAt = (repeat: number, maxLevel?: 1 | 2 | 3) =>
    decideAlert(state({ mode: "strict", policy: { repeatsByEpisode: { [EPISODE]: repeat } } }), prefs(), NOW, {
      newId: () => "iv",
      ...(maxLevel !== undefined && { maxLevel }),
    });

  it("a Strict repeat decides level 2 and delivers level 1 with clampedFrom on today's build", () => {
    const d = delivered(strictAt(1));
    expect(d.level).toBe(DELIVERABLE_LEVEL_TODAY);
    expect(d.clampedFrom, "the decision that was not kept must be visible").toBe(2);
  });

  it("the second Strict repeat decides level 3 and reports that, not the clamped value", () => {
    expect(delivered(strictAt(2)).clampedFrom).toBe(3);
  });

  it("no clamp is reported once the channel exists: Day 17's ceiling delivers level 2 outright", () => {
    const d = delivered(strictAt(1, 2));
    expect(d.level).toBe(2);
    expect(d.clampedFrom).toBeUndefined();
  });

  it("a ceiling between the rungs clamps only the rung above it", () => {
    expect(delivered(strictAt(2, 2)).level).toBe(2);
    expect(delivered(strictAt(2, 2)).clampedFrom).toBe(3);
    expect(delivered(strictAt(2, 3)).clampedFrom).toBeUndefined();
  });

  it("ladderCapped says a Strict session's ladder is inert on this build, and Gentle's is not", () => {
    // ALERT_SPEC ties the notice to a clamp, which a one-alert Strict session never sees;
    // this is the honest trigger, and the deviation is written up in the report.
    expect(ladderCapped("strict")).toBe(true);
    expect(ladderCapped("strict", 3)).toBe(false);
    expect(ladderCapped("gentle")).toBe(false);
    expect(ladderCapped("adaptive")).toBe(false);
  });
});

describe("§5.1 the per-episode repeat limit", () => {
  it("allows the first alert plus exactly two repeats, then reports episode_repeats", () => {
    const seen = [0, 1, 2, 3, 4].map((r) => decide(state({ policy: { repeatsByEpisode: { [EPISODE]: r } } })));
    expect(seen.map((d) => d.kind)).toEqual(["deliver", "deliver", "deliver", "silent", "silent"]);
    expect(seen[3]).toEqual({ kind: "silent", reason: "episode_repeats" });
  });

  it("counts only this episode: a spent episode does not spend the next one", () => {
    const st = state({ episodeId: "ep2", policy: { repeatsByEpisode: { ep1: 3 } } });
    const d = delivered(decide(st));
    expect(d.episodeId).toBe("ep2");
    expect(d.repeat).toBe(0);
  });
});

describe("§5.1 the cooldown, with the floors enforced here (D-070)", () => {
  it.each(MODES)("%s: the stored minutes are used when they are above the floor", (mode) => {
    const p = prefs({ cooldownMin: { gentle: 20, adaptive: 20, strict: 20 } });
    expect(cooldownMs(p, mode)).toBe(20 * MIN);
  });

  it.each(MODES)("%s: a stored value below the floor is raised to the floor, not trusted", (mode) => {
    const p = prefs({ cooldownMin: { gentle: 1, adaptive: 1, strict: 1 } });
    expect(cooldownMs(p, mode)).toBe(COOLDOWN_FLOOR_MIN[mode] * MIN);
  });

  it("the floors are the spec's: gentle 10, strict 3 (§3), adaptive 5 (the validator's minimum)", () => {
    expect(COOLDOWN_FLOOR_MIN).toEqual({ gentle: 10, adaptive: 5, strict: 3 });
  });

  it("a stored 1-minute cooldown cannot interrupt someone every minute", () => {
    const p = prefs({ cooldownMin: { gentle: 1, adaptive: 1, strict: 1 } });
    const last = NOW - 2 * MIN;
    const st = state({ policy: { lastDeliveredAt: last } });
    // Two minutes after the last delivery, the *stored* cooldown is long spent.
    expect(decide(st, p)).toEqual({ kind: "silent", reason: "cooldown" });
    expect(decide(st, p, last + 9 * MIN)).toEqual({ kind: "silent", reason: "cooldown" });
    // Ten minutes after it, gentle's floor is spent and the alert goes out.
    expect(decide(st, p, last + 10 * MIN).kind).toBe("deliver");
  });

  it("a non-numeric stored cooldown falls back to the mode's default", () => {
    const p = prefs({ cooldownMin: { gentle: Number.NaN, adaptive: Number.NaN, strict: Number.NaN } });
    expect(cooldownMs(p, "gentle")).toBe(15 * MIN);
    expect(cooldownMs(p, "strict")).toBe(5 * MIN);
  });

  it("the cooldown edge: one millisecond short is silent, the instant itself delivers", () => {
    const p = prefs();
    const cd = cooldownMs(p, "gentle");
    const st = state({ policy: { lastDeliveredAt: T0 } });
    expect(decide(st, p, T0 + cd - 1)).toEqual({ kind: "silent", reason: "cooldown" });
    expect(decide(st, p, T0 + cd).kind).toBe("deliver");
  });

  it("the cooldown spans episodes: a brand-new episode still waits", () => {
    const st = state({ episodeId: "ep9", policy: { lastDeliveredAt: NOW - MIN, repeatsByEpisode: {} } });
    expect(decide(st)).toEqual({ kind: "silent", reason: "cooldown" });
  });

  it("a last delivery in the future (a clock that went backwards) is treated as a live cooldown", () => {
    const st = state({ policy: { lastDeliveredAt: NOW + MIN } });
    expect(decide(st)).toEqual({ kind: "silent", reason: "cooldown" });
  });

  it("each mode waits its own cooldown: strict's 5 minutes delivers where gentle's 15 does not", () => {
    const p = prefs();
    const at = NOW + 6 * MIN;
    const policy = { lastDeliveredAt: NOW };
    expect(decide(state({ mode: "gentle", policy }), p, at)).toEqual({ kind: "silent", reason: "cooldown" });
    expect(decide(state({ mode: "strict", policy }), p, at).kind).toBe("deliver");
  });
});

describe("§5.1 the session cap", () => {
  it("delivers up to the cap and then reports session_cap", () => {
    const p = prefs({ maxPerSession: 3 });
    expect(decide(state({ policy: { sessionCount: 2 } }), p).kind).toBe("deliver");
    expect(decide(state({ policy: { sessionCount: 3 } }), p)).toEqual({ kind: "silent", reason: "session_cap" });
    expect(decide(state({ policy: { sessionCount: 4 } }), p)).toEqual({ kind: "silent", reason: "session_cap" });
  });

  it("uses the default when the stored cap is not a number", () => {
    expect(sessionLimit(prefs({ maxPerSession: Number.NaN }))).toBe(12);
    expect(sessionLimit(prefs({ maxPerSession: 30 }))).toBe(30);
  });
});

describe("§5.1 the hourly cap and the hard ceiling of 6 (D-070)", () => {
  const atTimes = (ts: readonly number[]) => state({ policy: { deliveredAt: [...ts] } });

  it("counts deliveries within the hour and ignores older ones", () => {
    expect(deliveriesInLastHour([NOW - HOUR_MS - 1, NOW - HOUR_MS, NOW - HOUR_MS + 1, NOW], NOW)).toBe(2);
  });

  it("the hour's edge: an entry exactly an hour old has fallen out of the window", () => {
    const p = prefs({ maxPerHour: 1 });
    expect(decide(atTimes([NOW - HOUR_MS + 1]), p)).toEqual({ kind: "silent", reason: "hourly_cap" });
    expect(decide(atTimes([NOW - HOUR_MS]), p).kind).toBe("deliver");
  });

  it("an entry in the future counts, so clock skew cannot buy an extra alert", () => {
    expect(deliveriesInLastHour([NOW + 10 * MIN], NOW)).toBe(1);
  });

  it("honours a stored cap below the ceiling", () => {
    const p = prefs({ maxPerHour: 2 });
    expect(decide(atTimes([NOW - MIN]), p).kind).toBe("deliver");
    expect(decide(atTimes([NOW - MIN, NOW - 2 * MIN]), p)).toEqual({ kind: "silent", reason: "hourly_cap" });
  });

  it("clamps a stored cap above the ceiling to 6, in every mode", () => {
    const p = prefs({ maxPerHour: 99 });
    expect(hourlyLimit(p)).toBe(HARD_MAX_PER_HOUR);
    const six = Array.from({ length: HARD_MAX_PER_HOUR }, (_, i) => NOW - (i + 1) * MIN);
    for (const mode of MODES) {
      // Five deliveries in the hour still allow a sixth; the sixth closes the hour.
      expect(decide(state({ mode, policy: { deliveredAt: six.slice(1) } }), p).kind, mode).toBe("deliver");
      expect(decide(state({ mode, policy: { deliveredAt: six } }), p), mode).toEqual({
        kind: "silent",
        reason: "hourly_cap",
      });
    }
  });

  it("the ceiling is not read from prefs: a cap of 99 cannot deliver a seventh alert in an hour", () => {
    const p = prefs({ maxPerHour: 99 });
    const seven = Array.from({ length: 7 }, (_, i) => NOW - (i + 1) * SEC);
    expect(decide(state({ policy: { deliveredAt: seven } }), p)).toEqual({ kind: "silent", reason: "hourly_cap" });
  });

  it("uses the default when the stored cap is not a number", () => {
    expect(hourlyLimit(prefs({ maxPerHour: Number.NaN }))).toBe(4);
  });
});

describe("§5.2 and §0: where the ceiling comes from", () => {
  it("defaults to what this build can deliver when the caller names no ceiling", () => {
    expect(deliverableCeiling(prefs(), NOW)).toBe(DELIVERABLE_LEVEL_TODAY);
    expect(deliverableCeiling(prefs(), NOW, 3)).toBe(3);
  });
});
