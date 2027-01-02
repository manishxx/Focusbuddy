/**
 * The check-in sound, as the effect runner needs it (AUDIO_SPEC §3/§4, FEASIBILITY item 10,
 * SD-4, SD-11, known gap 4).
 *
 * Two things live here: the **in-flight guard** over `chrome.offscreen.createDocument`, and
 * the one round trip that asks the document to play and waits for its answer.
 */
import type { Preferences } from "../../core/types";
import { PLAY_SOUND, readPlaySoundReply, type PlaySoundReply } from "../../offscreen/protocol";
import type { SoundPlayResult } from "../engine/ports";

/**
 * The offscreen API (`chrome.offscreen`) shipped in Chrome 109 and `AUDIO_PLAYBACK` with
 * it. `minimum_chrome_version` in the manifest is **120**, so on any browser that can
 * install this extension the answer is yes; the gate is here so that a runtime which is not
 * that browser answers honestly rather than throwing inside a delivery, and so that
 * `deliverableChannels()` has a fact to read instead of an assumption.
 *
 * It is a version gate rather than a feature probe because a probe cannot be written:
 * `fb/chrome-access` forbids reading `chrome.offscreen` as a value or with a computed key,
 * which is the rule that keeps every Chrome API reachable by lint. `chromeVersion.ts` makes
 * the same trade for `alarms.create({persistAcrossSessions})` (SD-1, D-022).
 */
export const OFFSCREEN_MIN_MAJOR = 109;

export function supportsOffscreen(userAgent: string): boolean {
  const m = /(?:^|[\s(]|\bHeadless)Chrome\/(\d{1,4})\./.exec(userAgent);
  if (m === null) return false;
  const major = Number(m[1]);
  return Number.isInteger(major) && major >= OFFSCREEN_MIN_MAJOR;
}

/**
 * ADR-0009 / AUDIO_SPEC §4: whether `"sound"` belongs in the deliverable channel set.
 *
 * Both facts are knowable **without a page**, which is the whole reason sound is never
 * "undetermined" in B-022's sense and `undeterminedChannels()` gains nothing from this day.
 * The overlay has a per-page answer; the sound has a per-build and per-preference one.
 */
export function soundChannelAvailable(facts: { enabled: boolean; offscreenSupported: boolean }): boolean {
  return facts.enabled && facts.offscreenSupported;
}

export type OffscreenDeps = {
  /** `chrome.offscreen.createDocument`, wrapped so the guard can be tested. */
  createDocument: () => Promise<void>;
  /** `chrome.runtime.sendMessage`, wrapped likewise. The reply is untrusted. */
  send: (message: unknown) => Promise<unknown>;
  /** The preferences this play should use, read at delivery rather than cached. */
  prefs: () => Promise<Preferences["sound"]>;
};

export type SoundAdapter = {
  play(): Promise<SoundPlayResult>;
  /** Test seam: how many times `createDocument` has actually been called. */
  creations(): number;
};

/**
 * ### The in-flight guard (FEASIBILITY item 10, known gap 4, spike pattern 4)
 *
 * The spike's `ensureOffscreen` had none, and Day 5's list of patterns that must not carry
 * into production puts it fourth. This is the fix, and it is deliberately **not** "ask
 * whether a document exists, then create one if not" — that sentence *is* the race, written
 * out: between the asking and the creating, a second alert does both.
 *
 * Instead there is one promise. The first caller makes it, every caller awaits it, and
 * `createDocument` is called once however many deliveries arrive together.
 *
 * **It is cleared when it settles, not cached for the worker's life** (AUDIO_SPEC §3).
 * Chrome closes the document after 30 s without audio, so a promise kept forever would be a
 * memory of a document that is no longer there, and every check-in after the first quiet
 * half-minute would send into nothing. Cleared on settle, the next delivery creates again;
 * concurrent deliveries within one creation still share the one call, which is all the
 * guard was ever for.
 *
 * **A rejection is not a failure.** Chrome allows one offscreen document per profile and
 * rejects `createDocument` when one is already open — and in this design that is the
 * *expected* answer whenever a previous delivery got there first. Rather than matching on
 * the error's text, which is a string Chrome is free to change, the rejection is swallowed
 * and the round trip below becomes the real test of whether the document is there: if it is
 * not, `sendMessage` fails and the delivery is refused. That is strictly stronger than
 * "treat 'already exists' as success", because a creation that failed for some *other*
 * reason is also caught — by the only check that actually proves anything.
 */
export function createOffscreenAudio(deps: OffscreenDeps): SoundAdapter {
  let inFlight: Promise<void> | null = null;
  let creations = 0;

  function ensureDocument(): Promise<void> {
    const existing = inFlight;
    if (existing !== null) return existing;
    creations += 1;
    const started = deps
      .createDocument()
      .catch(() => undefined)
      .finally(() => {
        // Only this promise clears itself: a later call may already have installed its own.
        if (inFlight === started) inFlight = null;
      });
    inFlight = started;
    return started;
  }

  return {
    creations: () => creations,
    async play() {
      let sound: Preferences["sound"];
      try {
        sound = await deps.prefs();
      } catch {
        return { ok: false, refusal: "failed" };
      }
      // The preference is read at the moment of delivery, so a sound switched off between
      // the decision and the delivery is not played. `deliverableChannels()` has already
      // kept level 2 from being decided at all in the ordinary case; this is the window
      // between the two, and the user's answer is the later one.
      if (!sound.enabled) return { ok: false, refusal: "disabled" };
      await ensureDocument();
      let raw: unknown;
      try {
        raw = await deps.send({ kind: PLAY_SOUND, tone: sound.tone, volume: sound.volume });
      } catch {
        // No document, or it did not answer: nobody can say a sound was made.
        return { ok: false, refusal: "unavailable" };
      }
      const reply: PlaySoundReply | null = readPlaySoundReply(raw);
      if (reply === null) return { ok: false, refusal: "failed" };
      if (!reply.ok) return { ok: false, refusal: reply.reason === "no_audio" ? "unavailable" : "failed" };
      return { ok: true };
    },
  };
}
