/**
 * The one message the offscreen document answers (AUDIO_SPEC §4).
 *
 * It is in its own module because both ends need the same words: the service worker's
 * adapter (`src/shell/adapters/sound.ts`) sends it and this document reads it. A contract
 * written twice is a contract that drifts.
 *
 * Both readers validate rather than cast. The document is reachable by
 * `chrome.runtime.sendMessage` from any extension context, and the spike's second "pattern
 * that must not carry into production" (FEASIBILITY §7) is exactly a listener that trusted
 * whatever it was handed.
 */
import type { SoundTone } from "../core/types";

export const PLAY_SOUND = "fb.sound.play";

export type PlaySoundMessage = {
  readonly kind: typeof PLAY_SOUND;
  readonly tone: SoundTone;
  /** `prefs.sound.volume`, 0–1 (validated since Day 03, clamped again at the recipe). */
  readonly volume: number;
};

/**
 * What the document answers. `ok: true` means the tone was scheduled on a context that was
 * `running` — which, as FEASIBILITY M7 says in so many words, **does not prove the user
 * heard it**. It is the strongest fact available without a person in the room, and
 * `deliveredVia` is built from it rather than from the decided level (D-088).
 */
export type PlaySoundReply =
  | {
      readonly ok: true;
      readonly tone: SoundTone;
      readonly pitchHz: number;
      readonly startSec: number;
      readonly contextState: string;
    }
  | { readonly ok: false; readonly reason: "bad_request" | "no_audio" | "failed" };

const TONES: readonly SoundTone[] = ["chime", "soft", "bell"];

/** The message, or `null` for anything else — including anything this document must ignore. */
export function readPlaySound(message: unknown): PlaySoundMessage | null {
  if (typeof message !== "object" || message === null) return null;
  if (!("kind" in message) || message.kind !== PLAY_SOUND) return null;
  if (!("tone" in message) || !("volume" in message)) return null;
  const { tone, volume } = message;
  if (typeof volume !== "number" || !Number.isFinite(volume)) return null;
  const known = TONES.find((t) => t === tone);
  if (known === undefined) return null;
  return { kind: PLAY_SOUND, tone: known, volume };
}

/** The reply, read back in the service worker without trusting its shape. */
export function readPlaySoundReply(value: unknown): PlaySoundReply | null {
  if (typeof value !== "object" || value === null || !("ok" in value)) return null;
  if (value.ok === true) {
    if (!("tone" in value) || !("pitchHz" in value) || !("startSec" in value) || !("contextState" in value))
      return null;
    const { tone, pitchHz, startSec, contextState } = value;
    const known = TONES.find((t) => t === tone);
    if (known === undefined || typeof pitchHz !== "number" || typeof startSec !== "number") return null;
    if (typeof contextState !== "string") return null;
    return { ok: true, tone: known, pitchHz, startSec, contextState };
  }
  if (value.ok !== false || !("reason" in value)) return null;
  const { reason } = value;
  if (reason !== "bad_request" && reason !== "no_audio" && reason !== "failed") return null;
  return { ok: false, reason };
}
