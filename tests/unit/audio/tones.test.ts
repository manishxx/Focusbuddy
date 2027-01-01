/**
 * SD-11, asserted as the **measurement** it is (FEASIBILITY M7, AUDIO_SPEC §2.1).
 *
 * M7 put the owner in the room with two runs. Run 1 — 0.4 s, the same pitch each time, 1 s
 * apart, no fade — was heard **1 of 3**. Run 2 — 0.6 s with a fade, rising pitch, 2 s apart
 * — was heard **6 of 6**. SD-11 states the difference as a requirement, so these are not
 * taste tests: each `it` below is one clause of a requirement that exists because somebody
 * sat and failed to hear two beeps out of three.
 *
 * ### Why these assertions are on data, and why that is the honest way
 * "A test cannot hear anything" (AUDIO_SPEC §6). Nothing in vitest can
 * establish that a tone was audible, and `ok: true` from the audio API does not prove it
 * either — M7 says so in those words. What *can* be established is that the numbers handed
 * to Web Audio are the numbers SD-11 requires: duration, a fade at each end, distinct
 * rising pitches across repeats, and a gap of at least two seconds. `planTone` exists so
 * that those numbers are a value rather than a side effect, and these tests read them.
 *
 * The part no test here covers is `renderTone`, which copies these numbers into
 * `createOscillator`, `setValueAtTime`, `start` and `stop`. That is stated rather than
 * papered over, and it is why AUDIO_SPEC §6 keeps two owner checks.
 */
import { describe, expect, it } from "vitest";
import {
  clampVolume,
  envelope,
  MIN_REPEAT_GAP_SEC,
  MIN_TONE_SEC,
  PITCH_STEPS,
  pitchForRepeat,
  planTone,
  TONE_RECIPES,
  toneDurationSec,
  validateRecipe,
} from "../../../src/core/audio";
import type { SoundTone } from "../../../src/core/types";

const TONES: readonly SoundTone[] = ["chime", "soft", "bell"];

/** The plan for the `repeat`-th play of a run, started as early as the gap allows. */
function run(tone: SoundTone, plays: number, volume = 1) {
  const out = [];
  let notBeforeSec = 0;
  // A caller asking as fast as it can: `nowSec` never advances on its own, so every play
  // after the first is held back by the gap rule alone. That is the options sample button
  // clicked repeatedly, which is exactly M7's shape.
  for (let repeat = 0; repeat < plays; repeat += 1) {
    const plan = planTone({ tone, volume, nowSec: 0, repeat, notBeforeSec });
    out.push(plan);
    notBeforeSec = plan.nextFreeSec;
  }
  return out;
}

describe("SD-11: the three recipes meet what M7 measured", () => {
  it.each(TONES)("%s satisfies every clause of SD-11", (tone) => {
    expect(validateRecipe(TONE_RECIPES[tone])).toEqual([]);
  });

  it.each(TONES)("%s is at least 0.5 s long (run 1's 0.4 s was heard 1 of 3)", (tone) => {
    expect(toneDurationSec(TONE_RECIPES[tone])).toBeGreaterThanOrEqual(MIN_TONE_SEC);
  });

  it.each(TONES)("%s fades in and out: the envelope starts and ends at silence", (tone) => {
    const recipe = TONE_RECIPES[tone];
    for (const partial of recipe.partials) {
      const points = envelope(recipe, partial, 1);
      const first = points.at(0);
      const last = points.at(-1);
      expect(first?.gain).toBe(0);
      expect(last?.gain).toBe(0);
      // A fade is a *ramp*, so the peak has to be reached later than the start and left
      // before the end. Equal times would be run 1's instant attack with a new name.
      const peak = Math.max(...points.map((p) => p.gain));
      expect(peak).toBeGreaterThan(0);
      const rise = points.find((p) => p.gain === peak);
      expect(rise?.atSec).toBeGreaterThan(first?.atSec ?? 0);
      const fall = [...points].reverse().find((p) => p.gain === peak);
      expect(fall?.atSec).toBeLessThan(last?.atSec ?? 0);
      // And the times only ever move forward, so the ramps are schedulable as written.
      const times = points.map((p) => p.atSec);
      expect([...times].sort((x, y) => x - y)).toEqual(times);
    }
  });

  it("the pitch ladder is distinct and rising", () => {
    expect(new Set(PITCH_STEPS).size).toBe(PITCH_STEPS.length);
    expect([...PITCH_STEPS].sort((a, b) => a - b)).toEqual([...PITCH_STEPS]);
  });

  it.each(TONES)("%s: six consecutive plays rise in pitch and never repeat one", (tone) => {
    const pitches = run(tone, PITCH_STEPS.length).map((p) => p.pitchHz);
    expect(new Set(pitches).size).toBe(pitches.length);
    for (let i = 1; i < pitches.length; i += 1) expect(pitches[i]).toBeGreaterThan(pitches[i - 1] ?? 0);
  });

  it.each(TONES)("%s: no two plays in a row share a pitch, wraps included", (tone) => {
    // Past the sixth the ladder wraps to the bottom, which is a fall. The invariant that
    // still holds on every play — and the one M7 actually measured — is that the next tone
    // is never the pitch the last one was. Twenty plays walks through three wraps.
    const pitches = run(tone, 20).map((p) => p.pitchHz);
    for (let i = 1; i < pitches.length; i += 1) expect(pitches[i]).not.toBe(pitches[i - 1]);
  });

  it("SD-11's gap is two seconds, and the test says so in figures", () => {
    // Deliberately a literal. The assertion below used to read
    // `toBeGreaterThanOrEqual(MIN_REPEAT_GAP_SEC)`, which is a test that cannot fail: lower
    // the constant and the assertion lowers with it. Found by running the negative control
    // — M7 run 1 was "1 s apart" and the gap test went on passing. This project has had
    // five tests that passed while proving less than they claimed, and that was nearly a
    // sixth. The requirement is pinned here, once, and the gap is asserted against 2.
    expect(MIN_REPEAT_GAP_SEC).toBe(2);
    expect(MIN_TONE_SEC).toBe(0.5);
  });

  it.each(TONES)("%s: repeats are at least 2 s apart, start to start", (tone) => {
    const starts = run(tone, 8).map((p) => p.startSec);
    for (let i = 1; i < starts.length; i += 1)
      expect((starts[i] ?? 0) - (starts[i - 1] ?? 0)).toBeGreaterThanOrEqual(2);
  });

  it.each(TONES)("%s: a tone never overlaps the next one", (tone) => {
    const plans = run(tone, 8);
    for (let i = 1; i < plans.length; i += 1)
      expect(plans[i]?.startSec ?? 0).toBeGreaterThanOrEqual(plans[i - 1]?.endSec ?? 0);
  });
});

describe("volume multiplies the envelope's peak and nothing else", () => {
  it("halving the volume halves every scheduled gain, and the times do not move", () => {
    const full = planTone({ tone: "chime", volume: 1, nowSec: 0, repeat: 0, notBeforeSec: 0 });
    const half = planTone({ tone: "chime", volume: 0.5, nowSec: 0, repeat: 0, notBeforeSec: 0 });
    expect(half.partials.map((p) => p.startSec)).toEqual(full.partials.map((p) => p.startSec));
    expect(half.partials.map((p) => p.stopSec)).toEqual(full.partials.map((p) => p.stopSec));
    expect(half.partials.map((p) => p.hz)).toEqual(full.partials.map((p) => p.hz));
    for (const [i, partial] of half.partials.entries()) {
      const there = full.partials[i]?.points ?? [];
      expect(partial.points.map((p) => p.gain)).toEqual(there.map((p) => p.gain / 2));
      expect(partial.points.map((p) => p.atSec)).toEqual(there.map((p) => p.atSec));
    }
  });

  it("volume 0 is silence, and still a well-formed schedule", () => {
    const plan = planTone({ tone: "bell", volume: 0, nowSec: 0, repeat: 0, notBeforeSec: 0 });
    expect(plan.partials.flatMap((p) => p.points.map((x) => x.gain))).toEqual(
      plan.partials.flatMap((p) => p.points.map(() => 0)),
    );
    expect(plan.endSec).toBeGreaterThan(plan.startSec);
  });

  it("clamps a volume outside 0–1, including NaN", () => {
    expect(clampVolume(-1)).toBe(0);
    expect(clampVolume(4)).toBe(1);
    expect(clampVolume(Number.NaN)).toBe(0);
    const loud = planTone({ tone: "soft", volume: 99, nowSec: 0, repeat: 0, notBeforeSec: 0 });
    const one = planTone({ tone: "soft", volume: 1, nowSec: 0, repeat: 0, notBeforeSec: 0 });
    expect(loud.partials[0]?.points).toEqual(one.partials[0]?.points);
  });

  it("never asks for a gain above 1, at full volume, on any tone", () => {
    for (const tone of TONES)
      for (const partial of run(tone, 1)[0]?.partials ?? [])
        for (const point of partial.points) expect(point.gain).toBeLessThanOrEqual(1);
  });
});

describe("planTone's clock", () => {
  it("starts now when nothing has played recently", () => {
    const plan = planTone({ tone: "chime", volume: 1, nowSec: 12.5, repeat: 0, notBeforeSec: 0 });
    expect(plan.startSec).toBe(12.5);
  });

  it("starts at `nowSec` when the context has moved past the gap by itself", () => {
    // The real case: check-ins are minutes apart, so the 2 s rule never binds and the tone
    // plays immediately. A gap that delayed a real check-in would be a bug.
    const plan = planTone({ tone: "chime", volume: 1, nowSec: 400, repeat: 3, notBeforeSec: 42 });
    expect(plan.startSec).toBe(400);
  });

  it("holds a too-soon play back to the earliest legal moment rather than dropping it", () => {
    const plan = planTone({ tone: "chime", volume: 1, nowSec: 10, repeat: 1, notBeforeSec: 11.5 });
    expect(plan.startSec).toBe(11.5);
    expect(plan.partials.length).toBeGreaterThan(0);
  });

  it("answers at the bottom of the ladder for a nonsense repeat rather than NaN", () => {
    expect(pitchForRepeat(TONE_RECIPES.soft, Number.NaN)).toBe(TONE_RECIPES.soft.baseHz);
    expect(pitchForRepeat(TONE_RECIPES.soft, -3)).toBeGreaterThan(0);
  });
});

describe("validateRecipe bites", () => {
  it("rejects run 1's tone: 0.4 s, no fade", () => {
    const bad = {
      ...TONE_RECIPES.soft,
      fadeInSec: 0,
      fadeOutSec: 0,
      partials: [
        {
          ...(TONE_RECIPES.soft.partials[0] ?? { ratio: 1, gain: 1, startSec: 0, wave: "sine" as const }),
          durationSec: 0.4,
        },
      ],
    };
    const errors = validateRecipe(bad);
    expect(errors.some((e) => e.includes("shorter than"))).toBe(true);
    expect(errors.some((e) => e.includes("no fade-in"))).toBe(true);
    expect(errors.some((e) => e.includes("no fade-out"))).toBe(true);
  });

  it("rejects a partial too short for its own fades", () => {
    const bad = {
      ...TONE_RECIPES.bell,
      partials: [
        {
          ...(TONE_RECIPES.bell.partials[0] ?? { ratio: 1, gain: 1, startSec: 0, wave: "sine" as const }),
          durationSec: 0.52,
        },
      ],
    };
    expect(validateRecipe(bad).some((e) => e.includes("too short for its own fades"))).toBe(true);
  });
});
