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
  HARD_MAX_PER_HOUR,
  HOUR_MS,
  MAX_REPEATS_PER_EPISODE,
  MIN_LEVEL,
  RUNG_CHANNELS,
  cooldownMs,
  decideAlert,
  decidedLevel,
  deliverableLevel,
  deliveriesInLastHour,
  highestDeliverableLevel,
  hourlyLimit,
  ladderRungs,
  missingChannels,
  levelIsDeliverable,
  sessionLimit,
} from "../../../src/core/policy";
import type { AlertDecision, DeliverableChannels } from "../../../src/core/policy";
import type { ActiveState, DeliveryChannel, Mode, Preferences } from "../../../src/core/types";
import {
  ALL_CHANNELS,
  DAY15_CHANNELS,
  DAY16_CHANNELS,
  EPISODE,
  LEVEL0_CHANNELS,
  MIN,
  SEC,
  T0,
  WITHOUT_OVERLAY,
  chans,
  ids,
  pending,
  prefs,
  state,
} from "./helpers";

const NOW = T0 + 30 * MIN;
const MODES: readonly Mode[] = ["gentle", "adaptive", "strict"];

function decide(
  st: ActiveState,
  p: Preferences = prefs(),
  now = NOW,
  channels: DeliverableChannels = DAY15_CHANNELS,
): AlertDecision {
  return decideAlert(st, p, now, { newId: ids().newId, channels });
}

/** A Strict session's first alert (decided level 1), against a given set. */
const strictFirst = (channels: DeliverableChannels) =>
  decideAlert(state({ mode: "strict" }), prefs(), NOW, { newId: () => "iv", channels });

/** The `deliver` branch, or a failure that says what came back instead. */
function delivered(d: AlertDecision): Extract<AlertDecision, { kind: "deliver" }> {
  if (d.kind !== "deliver") throw new Error(`expected a delivery, got silence: ${d.reason}`);
  return d;
}

describe("§2 the shape of a decision", () => {
  it("delivers with the episode's id, the caller's intervention id and repeat 0 for a first alert", () => {
    const gen = ids("x");
    const d = decideAlert(state(), prefs(), NOW, { newId: gen.newId, channels: DAY15_CHANNELS });
    expect(d).toEqual({ kind: "deliver", level: 1, interventionId: "x1", episodeId: EPISODE, repeat: 0 });
    expect(gen.count(), "exactly one id is minted per delivery").toBe(1);
  });

  it("mints no id when it stays silent", () => {
    const gen = ids("x");
    const d = decideAlert(state({ phase: "ON_TASK" }), prefs(), NOW, { newId: gen.newId, channels: DAY15_CHANNELS });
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
    const a = decideAlert(st, prefs(), NOW, { newId: () => "fixed", channels: DAY15_CHANNELS });
    const b = decideAlert(st, prefs(), NOW, { newId: () => "fixed", channels: DAY15_CHANNELS });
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

describe("§0/D-067 and ADR-0009: the clamp against the channel set", () => {
  const strictAt = (repeat: number, channels: DeliverableChannels = DAY15_CHANNELS) =>
    decideAlert(state({ mode: "strict", policy: { repeatsByEpisode: { [EPISODE]: repeat } } }), prefs(), NOW, {
      newId: () => "iv",
      channels,
    });

  it("a Strict repeat decides level 2 and delivers level 1 with clampedFrom on a Day 15 set", () => {
    const d = delivered(strictAt(1));
    expect(d.level).toBe(MIN_LEVEL);
    expect(d.clampedFrom, "the decision that was not kept must be visible").toBe(2);
  });

  it("the second Strict repeat decides level 3 and reports that, not the clamped value", () => {
    expect(delivered(strictAt(2)).clampedFrom).toBe(3);
  });

  it("no clamp is reported once the channel exists: a set with the sound delivers level 2 outright", () => {
    const d = delivered(strictAt(1, chans("badge", "panel", "notification", "sound")));
    expect(d.level).toBe(2);
    expect(d.clampedFrom).toBeUndefined();
  });

  it("a set that stops below a rung clamps only the rung above it", () => {
    const withSound = chans("badge", "panel", "notification", "sound");
    expect(delivered(strictAt(2, withSound)).level).toBe(2);
    expect(delivered(strictAt(2, withSound)).clampedFrom).toBe(3);
    expect(delivered(strictAt(2, ALL_CHANNELS)).clampedFrom).toBeUndefined();
  });

  /**
   * **The assertion the old integer ceiling could not express** (ADR-0009, D-085).
   *
   * Day 16's set has the notification and the overlay and no sound, so it is not a prefix
   * of the ladder: level 2 is a hole between two rungs that work. One integer cannot say
   * that — 3 would wave level 2 through to a sound that does not exist, 1 would leave the
   * overlay built and unreachable — so both halves are asserted here, in one test, with a
   * message that names which half broke. A single `expect` per half in two tests would let
   * a half-correct implementation look like one passing test and one unrelated failure.
   */
  it("a build with the notification and the overlay but no sound clamps level 2 and not level 3", () => {
    const two = delivered(strictAt(1, DAY16_CHANNELS));
    expect(two.level, "the clamping half: level 2 names the sound, which this set has not").toBe(1);
    expect(two.clampedFrom, "the clamping half: the level-2 decision must still be on the record").toBe(2);

    const three = delivered(strictAt(2, DAY16_CHANNELS));
    expect(three.level, "the non-clamping half: level 3 names the overlay, which this set has").toBe(3);
    expect(
      three.clampedFrom,
      "the non-clamping half: level 3 was delivered in full, so nothing was given up",
    ).toBeUndefined();
  });

  it("the missing channels of EVERY rung of the mode's ladder (D-117, D-119)", () => {
    // ALERT_SPEC ties the notice to a clamp, which a one-alert Strict session never sees;
    // an empty `missingChannels` over `ladderRungs` is the honest trigger.
    //
    // This replaces a `ladderCapped` boolean, retired in D-119 because it was this emptiness
    // with the detail thrown away — and the detail is what the shell needs, since it
    // subtracts the channels nobody has asked about yet *before* deciding whether to speak.
    // Every case the boolean had is kept below; each now also says **which** channel.
    const capped = (mode: Mode, channels: DeliverableChannels): DeliveryChannel[] =>
      missingChannels(ladderRungs(mode), channels);

    expect(capped("strict", DAY15_CHANNELS), "Strict's rungs are 1-3; this set delivers 1").toEqual([
      "sound",
      "overlay",
    ]);
    expect(capped("strict", ALL_CHANNELS), "every rung deliverable: nothing is given up").toEqual([]);
    // **The assertion this test used to make the other way round.** A set with the overlay
    // and no sound reaches rung 3 and has a hole at rung 2. Under ADR-0009's original
    // reading that was "not capped", because only the top rung was asked about — so a user
    // with the sound switched off heard nothing until a check-in had already arrived
    // without it, while a user with the overlay off was told before their first. D-115 had
    // already given `ladderNotice` a rule that weighs every rung; D-117 makes the gate ask
    // the same question, and a hole is now a hole wherever it is.
    expect(capped("strict", DAY16_CHANNELS), "a hole at rung 2 is a gap too").toEqual(["sound"]);
    expect(capped("strict", WITHOUT_OVERLAY), "and so is a hole at rung 3").toEqual(["overlay"]);
    // **Gentle and Adaptive stay silent, which is the property the change must not break.**
    // Their ladder is rung 1, rung 1 is the notification, and every shippable build has
    // notifications — so no channel set this product can produce leaves a non-Strict ladder
    // anything to report, whatever the sound and overlay preferences are. D-102 is the
    // record of getting this wrong once, and `alerts.test.ts` has asserted it from the
    // engine's side since Day 15.
    expect(capped("gentle", DAY15_CHANNELS)).toEqual([]);
    expect(capped("adaptive", DAY15_CHANNELS)).toEqual([]);
    expect(capped("gentle", ALL_CHANNELS)).toEqual([]);
    expect(capped("adaptive", ALL_CHANNELS)).toEqual([]);
    expect(capped("gentle", DAY16_CHANNELS)).toEqual([]);
    expect(capped("adaptive", WITHOUT_OVERLAY)).toEqual([]);
    // Gentle's only rung is the notification, so a shell without one does leave it a gap.
    expect(capped("gentle", LEVEL0_CHANNELS)).toEqual(["notification"]);
    expect(capped("strict", LEVEL0_CHANNELS), "and Strict loses all three").toEqual([
      "notification",
      "sound",
      "overlay",
    ]);
  });

  it("ladderRungs is the one list the gate and the sentence both read (D-117)", () => {
    expect(ladderRungs("strict")).toEqual([1, 2, 3]);
    expect(ladderRungs("gentle"), "rung 1 alone: the notification").toEqual([1]);
    expect(ladderRungs("adaptive")).toEqual([1]);
    // And `missingChannels` agrees with `levelIsDeliverable` rung by rung, over every mode
    // and every set these tests define — which is the invariant the retired boolean used to
    // state, kept as a property rather than as a second definition that could drift.
    for (const mode of ["gentle", "adaptive", "strict"] as const)
      for (const channels of [LEVEL0_CHANNELS, DAY15_CHANNELS, DAY16_CHANNELS, WITHOUT_OVERLAY, ALL_CHANNELS])
        expect(missingChannels(ladderRungs(mode), channels).length > 0).toBe(
          ladderRungs(mode).some((r) => !levelIsDeliverable(r, channels)),
        );
  });
});

describe("ADR-0009: the channel set and the rungs", () => {
  it("each rung names the channel it introduces, and only that", () => {
    expect(RUNG_CHANNELS[1]).toEqual(["notification"]);
    expect(RUNG_CHANNELS[2]).toEqual(["sound"]);
    expect(RUNG_CHANNELS[3]).toEqual(["overlay"]);
  });

  it("a level is deliverable exactly when every channel its rung names is in the set", () => {
    expect(levelIsDeliverable(1, DAY16_CHANNELS)).toBe(true);
    expect(levelIsDeliverable(2, DAY16_CHANNELS)).toBe(false);
    expect(levelIsDeliverable(3, DAY16_CHANNELS)).toBe(true);
    expect(levelIsDeliverable(1, LEVEL0_CHANNELS)).toBe(false);
  });

  it("the badge and the panel are never asked about: they are level 0 and unconditional", () => {
    // A set naming neither still delivers level 1, because no set can be missing them.
    expect(levelIsDeliverable(1, chans("notification"))).toBe(true);
    expect(levelIsDeliverable(3, chans("overlay"))).toBe(true);
  });

  it("highestDeliverableLevel walks down, so it finds a rung above a hole", () => {
    expect(highestDeliverableLevel(DAY16_CHANNELS, 3)).toBe(3);
    expect(highestDeliverableLevel(DAY16_CHANNELS, 2)).toBe(1);
    expect(highestDeliverableLevel(DAY16_CHANNELS, 1)).toBe(1);
    expect(highestDeliverableLevel(ALL_CHANNELS, 3)).toBe(3);
    expect(highestDeliverableLevel(LEVEL0_CHANNELS, 3), "no rung at all is deliverable").toBeUndefined();
  });

  it("a channel the ladder never names changes nothing", () => {
    // `page` is in `DeliveryChannel` for the record's sake and names no rung.
    expect(highestDeliverableLevel(chans("notification", "page"), 3)).toBe(1);
  });

  it("a set that can deliver no rung still delivers level 1, because level 0 carries it", () => {
    // D-077: whether the notification itself was shown is a delivery fact the record
    // tells the truth about (`deliveredVia: ["panel"]`), not a decision-time guess.
    expect(deliverableLevel(3, prefs(), NOW, LEVEL0_CHANNELS)).toBe(MIN_LEVEL);
    const d = delivered(strictFirst(LEVEL0_CHANNELS));
    expect(d.level).toBe(1);
    expect(d.clampedFrom, "level 1 was decided and level 1 was delivered").toBeUndefined();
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

describe("§5.2 and §0: what a decided level becomes", () => {
  it("keeps a decided level the set can deliver, and lowers one it cannot", () => {
    expect(deliverableLevel(3, prefs(), NOW, ALL_CHANNELS)).toBe(3);
    expect(deliverableLevel(2, prefs(), NOW, DAY16_CHANNELS)).toBe(1);
    expect(deliverableLevel(3, prefs(), NOW, DAY16_CHANNELS)).toBe(3);
    expect(deliverableLevel(3, prefs(), NOW, DAY15_CHANNELS)).toBe(1);
  });

  it("never raises a level: the set cannot promote a decision", () => {
    // Level 1 decided on a set that could carry level 3 is still level 1.
    expect(deliverableLevel(1, prefs(), NOW, ALL_CHANNELS)).toBe(1);
  });
});
