/**
 * The three check-in tones, as **data** (ADR-0012, AUDIO_SPEC §2.1, FEASIBILITY SD-11/M7).
 *
 * ### Why this file is data and not a player
 * SD-11 is a set of *measured* requirements, not preferences. FEASIBILITY M7 put the owner
 * in the room with two runs: 0.4 s, one pitch, 1 s apart, no fade was heard **1 of 3**;
 * 0.6 s with a fade, rising pitch, 2 s apart was heard **6 of 6**. So the envelope is not a
 * matter of taste and must be assertable. A player that schedules straight onto an
 * `AudioContext` can only be asserted by hearing it, and "a test cannot hear anything"
 * (AUDIO_SPEC §6). Expressed as recipes plus a pure `envelope()`, every property SD-11
 * names — duration, fade in, fade out, distinct rising pitches, the minimum gap — is a
 * value a test can read. The offscreen document then does nothing but hand these numbers
 * to Web Audio, and the part that cannot be tested is reduced to that handover.
 *
 * Nothing here imports anything. `Wave` is this module's own union rather than the DOM's
 * `OscillatorType` so that src/core stays a place that has never heard of Web Audio
 * (ADR-0001); it is assignable to `OscillatorType` where the renderer uses it.
 */
import type { SoundTone } from "../types";

/** The oscillator shapes these recipes use. Assignable to the DOM's `OscillatorType`. */
export type Wave = "sine" | "triangle";

/**
 * One voice of a tone. `ratio` multiplies the pitch this play was given, so a partial
 * keeps its interval as the pitch rises across repeats.
 */
export type TonePartial = {
  readonly ratio: number;
  /** 0–1, multiplying the recipe's `peakGain`. */
  readonly gain: number;
  readonly startSec: number;
  readonly durationSec: number;
  readonly wave: Wave;
};

/**
 * `peakGain` is what `prefs.sound.volume` multiplies (AUDIO_SPEC §2): the **envelope's
 * peak**, never the destination. Scaling the destination would change every sound the
 * document ever makes, including one already in flight, and there is no such thing as "the
 * volume of the offscreen document" — there is only the volume of this tone.
 */
export type ToneRecipe = {
  readonly tone: SoundTone;
  readonly baseHz: number;
  readonly peakGain: number;
  readonly fadeInSec: number;
  readonly fadeOutSec: number;
  readonly partials: readonly TonePartial[];
};

/** SD-11: every tone is at least this long. */
export const MIN_TONE_SEC = 0.5;

/** SD-11: repeats are at least this far apart. */
export const MIN_REPEAT_GAP_SEC = 2;

/**
 * SD-11: **distinct, rising pitches, never the same pitch twice in a row.**
 *
 * Six steps, because M7 run 2 was six beeps and all six were heard. They are just
 * intervals — a ninth, a third, a fourth, a fifth, a sixth — so a run up the ladder is
 * musical rather than a siren, which matters for a product whose user is already
 * overstimulated (ADR-0012).
 *
 * **What holds, exactly.** Within a run of six consecutive plays the pitch is strictly
 * rising and every step distinct. A seventh play in the same offscreen document wraps to
 * the bottom, which is a fall — reachable only by six deliberate sample clicks inside one
 * document's life, since `MIN_REPEAT_GAP_SEC` makes six plays take at least ten seconds and
 * Chrome closes the document after thirty without audio. The invariant that holds on
 * **every** play, wrap included, is the one M7 actually measured: the next pitch is never
 * the previous pitch. Both are asserted in `tests/unit/audio/tones.test.ts`.
 */
export const PITCH_STEPS: readonly number[] = Object.freeze([1, 9 / 8, 5 / 4, 4 / 3, 3 / 2, 5 / 3]);

const sine = (ratio: number, gain: number, startSec: number, durationSec: number, wave: Wave = "sine"): TonePartial =>
  Object.freeze({ ratio, gain, startSec, durationSec, wave });

/**
 * The three tones `prefs.sound.tone` has promised since Day 03.
 *
 * - `chime` — a two-note rising interval (the root, then a fifth above it).
 * - `soft` — a single sine with the slowest attack of the three.
 * - `bell` — a fundamental with a quieter, faster-decaying inharmonic partial at 2.76×,
 *   which is roughly where a struck bell's second mode sits.
 *
 * Every one of them is ≥ `MIN_TONE_SEC` with a fade at each end, which is the whole of
 * what M7 run 2 changed from run 1.
 */
export const TONE_RECIPES: Readonly<Record<SoundTone, ToneRecipe>> = Object.freeze({
  chime: Object.freeze({
    tone: "chime",
    baseHz: 523.25,
    peakGain: 0.16,
    fadeInSec: 0.04,
    fadeOutSec: 0.3,
    partials: Object.freeze([sine(1, 1, 0, 0.45), sine(1.5, 0.8, 0.2, 0.5)]),
  }),
  soft: Object.freeze({
    tone: "soft",
    baseHz: 440,
    peakGain: 0.18,
    fadeInSec: 0.18,
    fadeOutSec: 0.45,
    partials: Object.freeze([sine(1, 1, 0, 0.85)]),
  }),
  bell: Object.freeze({
    tone: "bell",
    baseHz: 392,
    peakGain: 0.17,
    fadeInSec: 0.02,
    fadeOutSec: 0.55,
    partials: Object.freeze([sine(1, 1, 0, 0.9), sine(2.76, 0.35, 0, 0.6, "triangle")]),
  }),
});

/** How long the whole tone lasts: the last moment any partial is still sounding. */
export function toneDurationSec(recipe: ToneRecipe): number {
  return recipe.partials.reduce((max, p) => Math.max(max, p.startSec + p.durationSec), 0);
}

/** `prefs.sound.volume` is validated 0–1 already (Day 03); clamped again, cheaply. */
export function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 0;
  return Math.min(1, Math.max(0, volume));
}

/**
 * The pitch for the `repeat`-th play in a run (AUDIO_SPEC §2.1). Zero is the first.
 *
 * Non-integer or negative indices answer at the bottom of the ladder rather than `NaN`:
 * the caller is a counter in the offscreen document and a wrong answer that is audible
 * beats a silent one.
 */
export function pitchForRepeat(recipe: ToneRecipe, repeat: number): number {
  const steps = PITCH_STEPS.length;
  const i = Number.isFinite(repeat) ? Math.abs(Math.floor(repeat)) % steps : 0;
  return recipe.baseHz * (PITCH_STEPS[i] ?? 1);
}

/** One scheduled gain point: the value the envelope ramps to, and when. */
export type EnvelopePoint = { readonly atSec: number; readonly gain: number };

/**
 * A partial's gain envelope, relative to the start of the tone: silence, a fade in to the
 * peak, the hold, and a fade out back to exactly zero.
 *
 * Four points rather than three, because "fade out" has to be a *ramp from the peak* and
 * not a ramp from wherever the last point left the value. `linearRampToValueAtTime` ramps
 * from the previous scheduled point, so the hold point is what makes the decay a decay.
 *
 * The fades are clamped to the partial's own length so the points are always
 * non-decreasing in time, even if a future recipe over-specifies them; `validateRecipe`
 * is what refuses such a recipe outright, and this is the belt to its braces.
 */
export function envelope(recipe: ToneRecipe, partial: TonePartial, volume: number): readonly EnvelopePoint[] {
  const peak = recipe.peakGain * partial.gain * clampVolume(volume);
  const span = partial.durationSec;
  const fadeIn = Math.min(recipe.fadeInSec, span / 2);
  const fadeOut = Math.min(recipe.fadeOutSec, span - fadeIn);
  const t = partial.startSec;
  return Object.freeze([
    { atSec: t, gain: 0 },
    { atSec: t + fadeIn, gain: peak },
    { atSec: t + span - fadeOut, gain: peak },
    { atSec: t + span, gain: 0 },
  ]);
}

/**
 * Whether a recipe meets SD-11. Exported so the test asserts the requirement over
 * `TONE_RECIPES` rather than over three hand-written expectations that could each be
 * wrong in the same way.
 */
export function validateRecipe(recipe: ToneRecipe): string[] {
  const errors: string[] = [];
  const total = toneDurationSec(recipe);
  if (!(total >= MIN_TONE_SEC)) errors.push(`${recipe.tone}: ${total}s is shorter than SD-11's ${MIN_TONE_SEC}s`);
  if (!(recipe.fadeInSec > 0)) errors.push(`${recipe.tone}: no fade-in`);
  if (!(recipe.fadeOutSec > 0)) errors.push(`${recipe.tone}: no fade-out`);
  if (!(recipe.peakGain > 0 && recipe.peakGain <= 1)) errors.push(`${recipe.tone}: peakGain out of range`);
  if (!(recipe.baseHz > 0)) errors.push(`${recipe.tone}: baseHz out of range`);
  if (recipe.partials.length === 0) errors.push(`${recipe.tone}: no partials`);
  for (const [i, p] of recipe.partials.entries()) {
    if (!(p.durationSec >= recipe.fadeInSec + recipe.fadeOutSec))
      errors.push(`${recipe.tone}: partial ${i} is too short for its own fades`);
    if (!(p.ratio > 0)) errors.push(`${recipe.tone}: partial ${i} ratio out of range`);
    if (!(p.gain > 0 && p.gain <= 1)) errors.push(`${recipe.tone}: partial ${i} gain out of range`);
    if (!(p.startSec >= 0)) errors.push(`${recipe.tone}: partial ${i} starts before the tone`);
  }
  return errors;
}
