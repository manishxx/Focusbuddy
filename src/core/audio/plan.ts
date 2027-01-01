/**
 * What the offscreen document will schedule, worked out as **pure data** before any
 * Web Audio node exists (AUDIO_SPEC §2.1, FEASIBILITY SD-11).
 *
 * ### Why a plan and not a player
 * SD-11's requirements are all properties of *when and at what pitch a tone is scheduled*:
 * at least 0.5 s long, a fade at each end, distinct rising pitches across repeats, at least
 * 2 s apart. A player that talks to an `AudioContext` can be asserted only by hearing it,
 * and AUDIO_SPEC §6 is explicit that a test cannot hear anything. Split this way, the part
 * that decides is pure and measurable and the part that cannot be tested is a dozen lines
 * that do nothing but copy these numbers into `createOscillator`, `setValueAtTime` and
 * `start`/`stop` (`src/offscreen/render.ts`).
 *
 * Every time here is in the `AudioContext`'s own clock, in seconds, absolute — the same
 * units `osc.start(when)` takes — so the renderer never does arithmetic of its own.
 */
import type { SoundTone } from "../types";
import {
  clampVolume,
  envelope,
  MIN_REPEAT_GAP_SEC,
  pitchForRepeat,
  TONE_RECIPES,
  toneDurationSec,
  type EnvelopePoint,
  type ToneRecipe,
  type Wave,
} from "./tones";

/** One oscillator, with the gain points it is ramped through. Absolute context times. */
export type ScheduledPartial = {
  readonly wave: Wave;
  readonly hz: number;
  readonly startSec: number;
  readonly stopSec: number;
  readonly points: readonly EnvelopePoint[];
};

export type TonePlan = {
  readonly tone: SoundTone;
  /** The pitch this play landed on, before each partial's `ratio`. */
  readonly pitchHz: number;
  /** Which step of the ladder this is, so the caller can count on. */
  readonly repeat: number;
  readonly startSec: number;
  readonly endSec: number;
  /**
   * The earliest start a **next** play may take and still honour SD-11's 2 s.
   * Measured start to start, which is how M7 measured it: run 2's beeps were 0.6 s long
   * and "2 s apart", so the gap is between the beginnings and not between a decay and the
   * next attack.
   */
  readonly nextFreeSec: number;
  readonly partials: readonly ScheduledPartial[];
};

export type PlanArgs = {
  readonly tone: SoundTone;
  /** `prefs.sound.volume`, 0–1; multiplies the envelope's peak and nothing else. */
  readonly volume: number;
  /** `AudioContext.currentTime` at the moment of the request. */
  readonly nowSec: number;
  /** This document's play counter: 0 is the first tone it has ever made. */
  readonly repeat: number;
  /** The previous plan's `nextFreeSec`; 0 when nothing has played yet. */
  readonly notBeforeSec: number;
};

/**
 * The plan for one play.
 *
 * **The 2 s gap is held by scheduling, not by a timer.** Web Audio takes an absolute start
 * time, so a play asked for too soon after the last one is simply scheduled at the earliest
 * moment that is far enough away. It still plays, nothing is dropped and no `setTimeout`
 * is involved — which matters because a timer in the offscreen document would be a second
 * lifetime to reason about on top of Chrome's own 30 s close (AUDIO_SPEC §3).
 *
 * In the product the gap never binds: a level-2 check-in happens once per episode and
 * episodes are minutes apart. It binds on the options sample button, clicked twice, which
 * is exactly the case M7 measured.
 */
export function planTone(args: PlanArgs): TonePlan {
  const recipe: ToneRecipe = TONE_RECIPES[args.tone];
  const volume = clampVolume(args.volume);
  const startSec = Math.max(args.nowSec, args.notBeforeSec);
  const pitchHz = pitchForRepeat(recipe, args.repeat);
  const span = toneDurationSec(recipe);
  const partials = recipe.partials.map((partial) =>
    Object.freeze({
      wave: partial.wave,
      hz: pitchHz * partial.ratio,
      startSec: startSec + partial.startSec,
      stopSec: startSec + partial.startSec + partial.durationSec,
      points: envelope(recipe, partial, volume).map((p) => Object.freeze({ atSec: startSec + p.atSec, gain: p.gain })),
    }),
  );
  return Object.freeze({
    tone: recipe.tone,
    pitchHz,
    repeat: args.repeat,
    startSec,
    endSec: startSec + span,
    // `span` is in here so a tone longer than the gap could never overlap its successor.
    nextFreeSec: startSec + Math.max(MIN_REPEAT_GAP_SEC, span),
    partials: Object.freeze(partials),
  });
}
