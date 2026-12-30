/**
 * ALERT_SPEC §5.2 / BR-6: quiet hours **downgrade, they do not silence**.
 *
 * ### A weakness in these tests, stated rather than hidden
 * `inQuietHours` reads `new Date(now)`, because the preference is written in *device
 * local* time. A test cannot pin a wall-clock hour without either fixing the time zone of
 * the run or asking the same `Date` for the local hour, and `atLocal()` in helpers.ts does
 * the latter: it inverts the very reading the code under test performs. So the tests below
 * do **not** prove the mapping from an epoch instant to a local hour; they prove what is
 * built on top of it — the `HH:MM` parse, the midnight-crossing comparison, the
 * `start === end` and unparseable cases, and that a quiet window downgrades instead of
 * silencing. `minuteOfDay` is tested directly, with no `Date` anywhere, and that is the
 * part a wrong implementation is most likely to get wrong.
 */
import { describe, expect, it } from "vitest";
import { decideAlert } from "../../../src/core/policy";
import { MINUTES_PER_DAY, inQuietHours, localMinuteOfDay, minuteOfDay } from "../../../src/core/policy";
import type { Preferences } from "../../../src/core/types";
import { ALL_CHANNELS, DAY15_CHANNELS, DAY16_CHANNELS, EPISODE, atLocal, ids, prefs, state } from "./helpers";
import type { DeliverableChannels } from "../../../src/core/policy";

const quiet = (start: string, end: string): Preferences["quietHours"] => ({ start, end });

describe("minuteOfDay", () => {
  it("parses the HH:MM shape the preferences validator accepts", () => {
    expect(minuteOfDay("00:00")).toBe(0);
    expect(minuteOfDay("07:30")).toBe(450);
    expect(minuteOfDay("23:59")).toBe(MINUTES_PER_DAY - 1);
  });

  it("rejects anything else, rather than reading a number out of it", () => {
    for (const bad of ["24:00", "7:30", "07:60", "0730", "07:3", "", "ab:cd", "07:30:00", " 07:30"]) {
      expect(minuteOfDay(bad), bad).toBeUndefined();
    }
  });

  it("localMinuteOfDay agrees with minuteOfDay on a known local hour", () => {
    expect(localMinuteOfDay(atLocal(13, 45))).toBe(minuteOfDay("13:45"));
  });
});

describe("inQuietHours", () => {
  it("is never quiet when the preference is null (the default)", () => {
    expect(inQuietHours(null, atLocal(3))).toBe(false);
    expect(inQuietHours(null, atLocal(23))).toBe(false);
  });

  it("a window inside one day is quiet from its start up to, but not including, its end", () => {
    const q = quiet("13:00", "14:00");
    expect(inQuietHours(q, atLocal(12, 59))).toBe(false);
    expect(inQuietHours(q, atLocal(13, 0))).toBe(true);
    expect(inQuietHours(q, atLocal(13, 59))).toBe(true);
    expect(inQuietHours(q, atLocal(14, 0))).toBe(false);
  });

  it("a window that crosses midnight covers both sides of it", () => {
    const q = quiet("22:00", "07:00");
    expect(inQuietHours(q, atLocal(21, 59))).toBe(false);
    expect(inQuietHours(q, atLocal(22, 0))).toBe(true);
    expect(inQuietHours(q, atLocal(23, 30))).toBe(true);
    expect(inQuietHours(q, atLocal(0, 0))).toBe(true);
    expect(inQuietHours(q, atLocal(6, 59))).toBe(true);
    expect(inQuietHours(q, atLocal(7, 0))).toBe(false);
    expect(inQuietHours(q, atLocal(12, 0))).toBe(false);
  });

  it("an empty window (start === end, which the validator rejects) is not quiet", () => {
    expect(inQuietHours(quiet("08:00", "08:00"), atLocal(8, 0))).toBe(false);
    expect(inQuietHours(quiet("08:00", "08:00"), atLocal(20, 0))).toBe(false);
  });

  it("an unparseable window is treated as quiet, the quieter of the two ways to be wrong", () => {
    expect(inQuietHours(quiet("ten", "07:00"), atLocal(12, 0))).toBe(true);
    expect(inQuietHours(quiet("22:00", "nope"), atLocal(12, 0))).toBe(true);
  });
});

describe("§5.2 quiet hours downgrade, they never silence", () => {
  const strictInQuiet = (now: number, channels: DeliverableChannels) =>
    decideAlert(
      state({ mode: "strict", policy: { repeatsByEpisode: { [EPISODE]: 2 } } }),
      prefs({ quietHours: quiet("22:00", "07:00") }),
      now,
      { newId: ids().newId, channels },
    );

  it("a level-3 decision inside quiet hours is delivered at level 1 with clampedFrom set", () => {
    const d = strictInQuiet(atLocal(23, 0), ALL_CHANNELS);
    expect(d.kind).toBe("deliver");
    if (d.kind !== "deliver") return;
    expect(d.level).toBe(1);
    expect(d.clampedFrom).toBe(3);
  });

  it("the same decision outside quiet hours keeps level 3 — so the downgrade is the clamp's cause", () => {
    const d = strictInQuiet(atLocal(12, 0), ALL_CHANNELS);
    expect(d.kind).toBe("deliver");
    if (d.kind !== "deliver") return;
    expect(d.level).toBe(3);
    expect(d.clampedFrom).toBeUndefined();
  });

  it("quiet hours never produce a silence: the check-in still goes out", () => {
    for (const hour of [22, 23, 0, 3, 6]) {
      const d = decideAlert(state(), prefs({ quietHours: quiet("22:00", "07:00") }), atLocal(hour), {
        newId: ids().newId,
        channels: DAY15_CHANNELS,
      });
      expect(d.kind, `${hour}:00`).toBe("deliver");
    }
  });

  it("a Gentle session in quiet hours reports no clamp: level 1 was all it ever decided", () => {
    const d = decideAlert(state(), prefs({ quietHours: quiet("22:00", "07:00") }), atLocal(23), {
      newId: ids().newId,
      channels: ALL_CHANNELS,
    });
    expect(d).toEqual({ kind: "deliver", level: 1, interventionId: "iv1", episodeId: EPISODE, repeat: 0 });
  });

  /**
   * ADR-0009 asks how quiet hours compose with the set, and this is the case that tells
   * the two possible answers apart. The decided level is 3; the set has the overlay and no
   * sound, so level 3 *is* deliverable. Capping to level 1 first and then clamping gives
   * level 1, which is what §5.2 means by "visual only". Clamping to the set first and then
   * capping would also give level 1 here — but it would have done so by way of level 3,
   * and with `clampedFrom: 3` either way the record cannot tell them apart. The assertion
   * that separates them is the **decided level 2** case below: cap-first yields level 1
   * with `clampedFrom: 2`, which is the same answer the set alone gives, and that
   * agreement is the proof the two rules are composing and not fighting.
   */
  it("caps to level 1 first and then clamps, so a quiet window beats a reachable level 3", () => {
    const three = strictInQuiet(atLocal(23, 0), DAY16_CHANNELS);
    expect(three.kind).toBe("deliver");
    if (three.kind !== "deliver") return;
    expect(three.level, "a quiet window is visual only even when the overlay is available").toBe(1);
    expect(three.clampedFrom).toBe(3);

    // The same set outside the window keeps level 3: the cap is the cause, not the set.
    const awake = strictInQuiet(atLocal(12, 0), DAY16_CHANNELS);
    expect(awake.kind).toBe("deliver");
    if (awake.kind !== "deliver") return;
    expect(awake.level).toBe(3);
  });

  it("a decided level 2 in quiet hours lands on level 1 whichever rule got there first", () => {
    const d = decideAlert(
      state({ mode: "strict", policy: { repeatsByEpisode: { [EPISODE]: 1 } } }),
      prefs({ quietHours: quiet("22:00", "07:00") }),
      atLocal(23, 0),
      { newId: ids().newId, channels: DAY16_CHANNELS },
    );
    expect(d.kind).toBe("deliver");
    if (d.kind !== "deliver") return;
    expect(d.level).toBe(1);
    expect(d.clampedFrom).toBe(2);
  });
});
