/**
 * The check-in sound settings (AUDIO_SPEC §4/§6.4, ADR-0012, FR-I9).
 *
 * **Play sample sound** — `label.playSample`, which has been in the message bank since
 * Day 04 wired to nothing. ADR-0012 calls it the mitigation for synthesising the tones
 * rather than shipping designed ones: the user hears the tone, on their own gesture,
 * before it is ever used to interrupt them.
 *
 * ### The three controls that make `prefs.sound` reachable
 * Day 17 shipped `notice.sound_disabled` — "Check-in sounds are turned off" — while no
 * control could turn them off, and shipped three tones while nothing could choose one
 * but the default. Both halves are the defect class D-096 and D-119 retired: a branch the
 * product can state but the user cannot reach. The enable checkbox, the tone radio group
 * and the volume slider are that reach, and they are written the way `Overlay.tsx`
 * writes: **one patch, then re-read**, because the engine is the single writer.
 *
 * Unlike the overlay toggle this asks Chrome for **nothing**. There is no host permission
 * behind a sound and `offscreen` is already in the manifest, so there is no gesture to
 * spend and no grant that could leave the preference and the capability disagreeing —
 * D-078's two facts are one fact here.
 *
 * ### Why the sample plays here and not through the offscreen document
 * An options page is an extension page with an `AudioContext` of its own and, inside a
 * click handler, a user gesture — so it needs neither the offscreen document nor a new
 * command in the router. What it does use is the **same recipe and the same renderer** the
 * real check-in uses (`planTone`, `renderTone`), which is the part that matters: a sample
 * that sounded different from the interruption would be worse than no sample at all.
 *
 * ### The sample is still not a delivery
 * Clicking **Play sample sound** sends no command, writes no preference and creates no
 * intervention: AUDIO_SPEC §6.4 read literally. It plays `current`, the preferences as
 * last read back from the engine, which is also exactly what the controls are showing —
 * this page keeps no draft. Every control writes through on change and re-reads, so
 * "shown" and "stored" are the same value by construction rather than by a second copy
 * the page would have to keep in step.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { planTone } from "../../core/audio";
import { format } from "../../core/messages";
import { renderTone } from "../../offscreen/render";
import { send } from "../shared/client";
import type { Preferences } from "../../core/types";

type SoundPrefs = Preferences["sound"];

const TONES: readonly SoundPrefs["tone"][] = ["chime", "soft", "bell"];

/** Each tone with the bank key that names it, in the order AUDIO_SPEC §4 lists them. */
const TONE_LABELS: readonly (readonly [SoundPrefs["tone"], "label.toneChime" | "label.toneSoft" | "label.toneBell"])[] =
  [
    ["chime", "label.toneChime"],
    ["soft", "label.toneSoft"],
    ["bell", "label.toneBell"],
  ];

/**
 * The slider's steps. A range over 0–1 in twentieths: the core validator clamps to 0–1,
 * and this sends values already inside it rather than leaning on the clamp.
 */
const VOLUME_STEP = 0.05;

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

  /** A re-read, for `update` to call once the engine has taken a patch. */
  const load = useCallback(async (): Promise<void> => {
    const read = readSoundPrefs(await send("prefs.get", {}));
    if (read !== null) setPrefs(read);
  }, []);

  /**
   * One patch, then re-read — `Overlay.tsx`'s idiom, for its reason: the engine is the
   * single writer and the page assumes nothing about what a patch did. A refused or
   * unreachable write leaves the controls showing what is stored, and says so.
   */
  const update = useCallback(
    async (patch: SoundPrefs): Promise<void> => {
      try {
        await send("prefs.update", { patch: { sound: patch } });
        setFailed(false);
        await load();
      } catch {
        setFailed(true);
      }
    },
    [load],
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
      <div className="fb-field">
        <label className="fb-label" htmlFor="fb-sound-enabled">
          <input
            id="fb-sound-enabled"
            type="checkbox"
            checked={current.enabled}
            onChange={() => void update({ ...current, enabled: !current.enabled })}
          />
          {format("settings.soundEnable")}
        </label>
      </div>
      {/*
        A radio group, not a `<select>`: three named, mutually exclusive choices the user is
        here to compare by ear. All three names are on the page and in the accessibility
        tree without opening a listbox, which is what `SetUp.tsx` does for the three check-in
        styles. The countdown next door stays a `<select>` because six ordinal numbers are
        the case a listbox is for.
      */}
      <fieldset className="fb-fieldset">
        <legend>{format("settings.soundTone")}</legend>
        {TONE_LABELS.map(([tone, key]) => (
          <label className="fb-chip-label" key={tone}>
            <input
              type="radio"
              name="fb-sound-tone"
              value={tone}
              checked={current.tone === tone}
              disabled={!current.enabled}
              onChange={() => void update({ ...current, tone })}
            />
            {format(key)}
          </label>
        ))}
      </fieldset>
      <div className="fb-field">
        <label className="fb-label" htmlFor="fb-sound-volume">
          {format("settings.soundVolume")}
        </label>
        <input
          id="fb-sound-volume"
          className="fb-value"
          type="range"
          min={0}
          max={1}
          step={VOLUME_STEP}
          value={current.volume}
          disabled={!current.enabled}
          onChange={(event) => {
            const asked = Number(event.target.value);
            if (!Number.isFinite(asked)) return;
            // Sent inside 0–1 rather than relying on the validator's clamp.
            const volume = Math.min(1, Math.max(0, asked));
            void update({ ...current, volume });
          }}
        />
      </div>
      <button type="button" className="fb-btn" onClick={() => playSample(current)}>
        {format("label.playSample")}
      </button>
      {failed ? <p className="fb-failed">{format("panel.commandFailed")}</p> : null}
    </section>
  );
}
