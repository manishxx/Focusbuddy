/**
 * The offscreen document's player: **one shared `AudioContext`**, a play counter and the
 * earliest next start (FEASIBILITY SD-11, AUDIO_SPEC §2.1/§3).
 *
 * ### Why the context is shared, and why that is the part worth a test
 * M7 found that a fresh context per beep works too. SD-11 still names a shared one, and
 * the reason it gives is the reason this file exists: a context per beep is an unbounded
 * number of contexts, and Chrome caps them per page. So "one context, however many plays"
 * is a property, and `makeContext` being a dependency is how it is asserted without a
 * browser.
 *
 * ### What lives here rather than in core
 * The two pieces of state a plan needs and cannot compute: which step of the pitch ladder
 * this document has reached, and when the last tone started. Both belong to the document's
 * lifetime, and **that lifetime is Chrome's to end** — it closes the document after 30 s
 * without audio (FEASIBILITY item 10), which resets the ladder to its bottom for free. No
 * timer of ours runs here; AUDIO_SPEC §3 removed the one v1.0 of the spec proposed.
 *
 * ### What it refuses
 * A context that has been closed is replaced rather than used, and a context that will not
 * reach `running` is reported as `no_audio` instead of being claimed as a delivery. A
 * sound nobody could have heard must not reach `deliveredVia` (D-088).
 */
import { planTone, type TonePlan } from "../core/audio";
import type { PlaySoundMessage, PlaySoundReply } from "./protocol";

/** As much of `AudioContext` as the player itself touches; the real one satisfies it. */
export type AudioContextLike = {
  readonly currentTime: number;
  readonly state: AudioContextState;
  resume(): Promise<void>;
};

export type SoundPlayer = {
  play(request: PlaySoundMessage): Promise<PlaySoundReply>;
  /** Test seam: how many contexts have been constructed over this document's life. */
  contextsCreated(): number;
};

export function createSoundPlayer<C extends AudioContextLike>(deps: {
  makeContext: () => C;
  render: (ctx: C, plan: TonePlan) => void;
}): SoundPlayer {
  let shared: C | null = null;
  let created = 0;
  /** Which step of the ladder the next tone takes (SD-11: never the same pitch twice). */
  let repeat = 0;
  /** The earliest start that still honours the 2 s gap; 0 until something has played. */
  let notBeforeSec = 0;

  function context(): C {
    // "closed" is terminal: a closed context can schedule nothing, so it is replaced. This
    // is the same shape as the offscreen document's own guard — assume it may be gone, and
    // make a new one rather than checking first and acting on a stale answer (SD-4).
    if (shared !== null && shared.state === "closed") shared = null;
    if (shared === null) {
      shared = deps.makeContext();
      created += 1;
    }
    return shared;
  }

  return {
    contextsCreated: () => created,
    async play(request) {
      let ctx: C;
      try {
        ctx = context();
      } catch {
        return { ok: false, reason: "no_audio" };
      }
      // FEASIBILITY item 10 measured `running` with no user gesture, so this is for the
      // case where that does not hold rather than the expected one. It costs nothing when
      // the context is already running.
      if (ctx.state === "suspended") {
        try {
          await ctx.resume();
        } catch {
          return { ok: false, reason: "no_audio" };
        }
      }
      if (ctx.state !== "running") return { ok: false, reason: "no_audio" };
      const plan = planTone({
        tone: request.tone,
        volume: request.volume,
        nowSec: ctx.currentTime,
        repeat,
        notBeforeSec,
      });
      try {
        deps.render(ctx, plan);
      } catch {
        // Nothing was scheduled, so neither counter moves: the next play takes this
        // pitch and this slot, and the record says the sound did not happen.
        return { ok: false, reason: "failed" };
      }
      repeat += 1;
      notBeforeSec = plan.nextFreeSec;
      return {
        ok: true,
        tone: plan.tone,
        pitchHz: plan.pitchHz,
        startSec: plan.startSec,
        contextState: ctx.state,
      };
    },
  };
}
