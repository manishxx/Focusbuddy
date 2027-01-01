/**
 * The check-in sound settings (AUDIO_SPEC §4/§6.4, ADR-0012, FR-I9).
 *
 * One control: **Play sample sound** — `label.playSample`, which has been in the message
 * bank since Day 04 wired to nothing. ADR-0012 calls it the mitigation for synthesising
 * the tones rather than shipping designed ones: the user hears the tone, on their own
 * gesture, before it is ever used to interrupt them.
 *
 * ### Why the sample plays here and not through the offscreen document
 * An options page is an extension page with an `AudioContext` of its own and, inside a
 * click handler, a user gesture — so it needs neither the offscreen document nor a new
 * command in the router. What it does use is the **same recipe and the same renderer** the
 * real check-in uses (`planTone`, `renderTone`), which is the part that matters: a sample
 * that sounded different from the interruption would be worse than no sample at all.
 *
 * ### Recorded nowhere
 * No command is sent, no preference is written, no intervention exists and nothing reaches
 * storage. The sample is not a delivery: it is the user listening to their own settings.
 * That is AUDIO_SPEC §6.4 read literally, and also the reason this file holds no state but
 * the one it needs to label its own button.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { planTone } from "../../core/audio";
import { format } from "../../core/messages";
import { renderTone } from "../../offscreen/render";
import { send } from "../shared/client";
import type { Preferences } from "../../core/types";

type SoundPrefs = Preferences["sound"];

const TONES: readonly SoundPrefs["tone"][] = ["chime", "soft", "bell"];

/** Reads `prefs.sound` out of a `prefs.get` reply without trusting its shape. */
export function readSoundPrefs(data: unknown): SoundPrefs | null {
  if (typeof data !== "object" || data === null || !("prefs" in data)) return null;
  const value: unknown = data.prefs;
  if (typeof value !== "object" || value === null || !("sound" in value)) return null;
  const sound: unknown = value.sound;
  if (typeof sound !== "object" || sound === null) return null;
  if (!("enabled" in sound) || !("tone" in sound) || !("volume" in sound)) return null;
  const { enabled, tone, volume } = sound;
  if (typeof enabled !== "boolean" || typeof volume !== "number" || !Number.isFinite(volume)) return null;
  const known = TONES.find((t) => t === tone);
  if (known === undefined) return null;
  return { enabled, tone: known, volume };
}

export function SoundSettings() {
  const [prefs, setPrefs] = useState<SoundPrefs | null>(null);
  const [failed, setFailed] = useState(false);
  /**
   * One `AudioContext` for this page, for SD-11's reason: a context per click is an
   * unbounded number of contexts, and a user trying the three tones will click more than
   * once. The play counter goes with it, so repeated samples rise in pitch exactly as
   * repeated check-ins would — which is the property M7 measured.
   */
  const audio = useRef<AudioContext | null>(null);
  const repeat = useRef(0);
  const notBefore = useRef(0);

  useEffect(() => {
    let live = true;
    const apply = (value: unknown): void => {
      const read = readSoundPrefs(value);
      if (live && read !== null) setPrefs(read);
    };
    send("prefs.get", {}).then(apply, () => undefined);
    return () => {
      live = false;
    };
  }, []);

  /** Released when the page goes away, so a background tab holds no audio hardware. */
  useEffect(
    () => () => {
      const ctx = audio.current;
      audio.current = null;
      if (ctx !== null) void ctx.close().catch(() => undefined);
    },
    [],
  );

  /**
   * The gesture. Nothing is awaited before the context is built: Chrome wants audio started
   * from the click itself, and the preferences were read when the page loaded.
   */
  const playSample = useCallback((sound: SoundPrefs): void => {
    try {
      audio.current ??= new AudioContext();
      const ctx = audio.current;
      const plan = planTone({
        tone: sound.tone,
        volume: sound.volume,
        nowSec: ctx.currentTime,
        repeat: repeat.current,
        notBeforeSec: notBefore.current,
      });
      renderTone(ctx, plan);
      repeat.current += 1;
      notBefore.current = plan.nextFreeSec;
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  if (prefs === null) return null;
  const current = prefs;

  return (
    <section className="fb-card">
      <h2 className="fb-h1">{format("settings.sound")}</h2>
      <p className="fb-muted">{format("settings.soundHelp")}</p>
      <button type="button" className="fb-btn" onClick={() => playSample(current)}>
        {format("label.playSample")}
      </button>
      {failed ? <p className="fb-failed">{format("panel.commandFailed")}</p> : null}
    </section>
  );
}
