/**
 * The handover to Web Audio, and nothing else (ADR-0012).
 *
 * Every number here was decided by `planTone`, in the context's own clock, so this file
 * contains no arithmetic and no policy. That is deliberate: it is the one part of the sound
 * that no unit test can check, so it is kept down to the calls themselves. What it can be
 * checked for is what it does **not** do — there is no `getUserMedia` on any path, no
 * `createMediaStreamSource`, no recording, nothing that could reach a microphone
 * (AUDIO_SPEC §5, enforced by `fb/no-audio-capture`).
 */
import type { TonePlan } from "../core/audio";

/**
 * Schedules one planned tone. Each partial gets its own oscillator and gain node, ramped
 * through the plan's points: `setValueAtTime` for the first (silence, at the attack) and
 * `linearRampToValueAtTime` for the rest, because a ramp runs from the previously
 * scheduled point and the fade out has to start from the peak rather than from wherever
 * the value happened to be.
 *
 * The nodes are disconnected when the oscillator ends. Chrome would collect them anyway
 * once they are unreferenced and stopped, but a document that is kept alive by a run of
 * samples should not be accumulating graph.
 */
export function renderTone(ctx: AudioContext, plan: TonePlan): void {
  for (const partial of plan.partials) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = partial.wave;
    osc.frequency.setValueAtTime(partial.hz, partial.startSec);
    const [first, ...rest] = partial.points;
    if (first !== undefined) gain.gain.setValueAtTime(first.gain, first.atSec);
    for (const point of rest) gain.gain.linearRampToValueAtTime(point.gain, point.atSec);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(partial.startSec);
    osc.stop(partial.stopSec);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
  }
}
