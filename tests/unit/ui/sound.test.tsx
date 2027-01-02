// @vitest-environment jsdom
/**
 * The check-in sound controls on the options page (AUDIO_SPEC §4/§6.4, FR-I9).
 *
 * ### What this file exists to pin
 * Day 17 shipped `notice.sound_disabled` — "Check-in sounds are turned off" — while nothing
 * in `src/ui/**` wrote `prefs.sound`, so no user could reach the branch that sentence
 * describes; and it shipped three tones while `prefs.sound.tone` was `"chime"` on every
 * path a user could take. That is the defect class D-096 and D-119 retired. The assertions
 * here are therefore about **a gesture arriving at `prefs.update`**, not about a handler
 * existing: every write test clicks a real control, lets the real `send` run, and reads
 * what came out of `chrome.runtime.sendMessage`.
 *
 * ### Why the fake is allowed to be the witness (D-118, D-120, D-124)
 * `installChrome` below is a **transport recorder**, not a second implementation of the
 * product: it records the envelopes the component's own call to the real
 * `src/ui/shared/client.ts` put on the wire, and applies the patch to a store exactly as
 * any recipient would so that the component's re-read sees it. Nothing it returns is
 * computed from a copy of the component's logic, so an assertion against `fake.sent` or
 * `fake.prefs.sound` fails when the component stops writing. The negative controls in the
 * Day 17 record are what establish that, and they are the evidence, not this paragraph.
 *
 * ### What cannot be tested here, and is an owner check instead
 * Whether any of the three tones is audible, and whether the slider's positions are
 * usefully different to the ear. jsdom has no audio; `installAudio` is a recorder, and a
 * recorder cannot hear (AUDIO_SPEC §6).
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pitchForRepeat, TONE_RECIPES } from "../../../src/core/audio";
import { SoundSettings } from "../../../src/ui/options/Sound";

type SoundPrefs = { enabled: boolean; tone: "chime" | "soft" | "bell"; volume: number };
type Sent = { type: string; payload: unknown };
type Started = { hz: number; startSec: number };

const DEFAULTS: SoundPrefs = { enabled: true, tone: "chime", volume: 0.5 };

/**
 * A recording stand-in for Web Audio. Only the first frequency each oscillator is given is
 * kept, which is the partial's scheduled pitch — enough to say *which recipe* was planned.
 */
function installAudio() {
  const started: Started[] = [];
  const ramps: { value: number; atSec: number }[][] = [];
  class FakeContext {
    currentTime = 0;
    state = "running";
    destination = {};
    createOscillator() {
      const points: { hz: number; at: number }[] = [];
      const node = {
        type: "sine",
        frequency: { setValueAtTime: (hz: number, at: number) => points.push({ hz, at }) },
        connect: () => undefined,
        disconnect: () => undefined,
        onended: null as (() => void) | null,
        start: (when: number) => {
          node.startedAt = when;
        },
        stop: () => {
          started.push({ hz: points[0]?.hz ?? 0, startSec: node.startedAt });
        },
        startedAt: 0,
      };
      return node;
    }
    createGain() {
      const mine: { value: number; atSec: number }[] = [];
      ramps.push(mine);
      return {
        gain: {
          setValueAtTime: (value: number, atSec: number) => mine.push({ value, atSec }),
          linearRampToValueAtTime: (value: number, atSec: number) => mine.push({ value, atSec }),
        },
        connect: () => undefined,
        disconnect: () => undefined,
      };
    }
    close() {
      return Promise.resolve();
    }
  }
  Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: FakeContext });
  return { started, ramps };
}

/**
 * Records every envelope and applies a `prefs.update` patch to its own store, so the
 * component's re-read (`load`) observes the write the way it would in the product. The
 * patch is stored as given: the fake never repairs or completes it, because a fake that
 * filled in a field the component forgot would hide exactly the bug worth catching.
 */
function installChrome(sound: SoundPrefs = DEFAULTS, options: { updateFails?: boolean } = {}) {
  const sent: Sent[] = [];
  const prefs = { sound: { ...sound } };
  const api = {
    runtime: {
      getManifest: () => ({ optional_host_permissions: [] }),
      sendMessage: (message: { id: string; type: string; payload: unknown }) => {
        sent.push({ type: message.type, payload: message.payload });
        if (message.type === "prefs.update") {
          if (options.updateFails === true)
            return Promise.resolve({ id: message.id, ok: false, error: "invalid_argument" });
          prefs.sound = (message.payload as { patch: { sound: SoundPrefs } }).patch.sound;
        }
        return Promise.resolve({ id: message.id, ok: true, data: { prefs } });
      },
    },
  };
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: api });
  return { sent, prefs };
}

/** No jest-dom matchers in this project, so the DOM properties are read directly. */
const checked = (el: HTMLElement): boolean => el instanceof HTMLInputElement && el.checked;
const disabled = (el: HTMLElement): boolean => el instanceof HTMLInputElement && el.disabled;

const enableBox = () => screen.getByLabelText("Play a sound with check-ins");
const toneRadio = (name: string) => screen.getByRole("radio", { name });
const slider = () => screen.getByLabelText("How loud the sound is");
const sampleButton = () => screen.getByRole("button", { name: "Play sample sound" });

/** Every `prefs.update` patch the component sent, in order. */
const patches = (sent: Sent[]): SoundPrefs[] =>
  sent.filter((s) => s.type === "prefs.update").map((s) => (s.payload as { patch: { sound: SoundPrefs } }).patch.sound);

async function mount(sound: SoundPrefs = DEFAULTS, options: { updateFails?: boolean } = {}) {
  const audio = installAudio();
  const fake = installChrome(sound, options);
  render(<SoundSettings />);
  await screen.findByLabelText("Play a sound with check-ins");
  return { audio, fake };
}

beforeEach(() => {
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: { randomUUID: () => "11111111-1111-4111-8111-111111111111" },
  });
});

afterEach(cleanup);

describe("the enable checkbox reaches prefs.update", () => {
  it("sends the negation of `enabled`, and changes nothing else", async () => {
    const { fake } = await mount({ enabled: true, tone: "bell", volume: 0.25 });
    await userEvent.click(enableBox());
    // The whole patch, not just its `enabled`: a control that dropped `tone` or rounded
    // `volume` on its way past would be a silent preference reset, and the validator would
    // accept it. `toEqual` on the object is what makes "nothing else changed" an assertion
    // rather than a sentence in a title.
    expect(patches(fake.sent)).toEqual([{ enabled: false, tone: "bell", volume: 0.25 }]);
  });

  it("turns sounds back on from off", async () => {
    const { fake } = await mount({ enabled: false, tone: "chime", volume: 0.5 });
    await userEvent.click(enableBox());
    expect(patches(fake.sent)).toEqual([{ enabled: true, tone: "chime", volume: 0.5 }]);
  });

  /**
   * The assertion this whole file is for. It does not ask whether a handler is attached or
   * whether state moved: it asks whether **a user's click left the page**. Delete the
   * `send("prefs.update", …)` call from `update` and this fails on the first expectation,
   * with the handler still present and still invoked.
   */
  it("D-096/D-119: a real gesture puts a real `prefs.update` on the wire", async () => {
    const { fake } = await mount({ enabled: true, tone: "chime", volume: 0.5 });
    fake.sent.length = 0;
    await userEvent.click(enableBox());

    const updates = fake.sent.filter((s) => s.type === "prefs.update");
    expect(updates, "the click must reach the worker, not merely a setState").toHaveLength(1);
    // Shaped as the router demands: exactly `{patch: {sound}}`, since `prefs.update`
    // rejects a payload whose only key is not `patch` (router.ts) — a patch the page could
    // not have sent is not evidence that the page can write.
    expect(Object.keys(updates[0]?.payload as object)).toEqual(["patch"]);
    expect(Object.keys((updates[0]?.payload as { patch: object }).patch)).toEqual(["sound"]);
    // And it landed: the recipient's own copy now disagrees with the default, which is the
    // fact `notice.sound_disabled` needs in order to be reachable at all.
    expect(fake.prefs.sound.enabled).toBe(false);
    // The page shows what the engine came back with, not what it hoped for.
    expect(checked(enableBox())).toBe(false);
  });

  it("a refused write leaves the controls showing what is stored, and says so", async () => {
    const { fake } = await mount({ enabled: true, tone: "chime", volume: 0.5 }, { updateFails: true });
    await userEvent.click(enableBox());
    expect(fake.prefs.sound.enabled).toBe(true);
    expect(checked(enableBox())).toBe(true);
    expect(await screen.findByText("That did not go through, so nothing changed.")).toBeTruthy();
  });
});

describe("the tone selector", () => {
  it.each([
    ["Chime", "chime"],
    ["Soft", "soft"],
    ["Bell", "bell"],
  ])("choosing %s sends tone %j", async (label, tone) => {
    // Started from a tone that is not the one being chosen, so every case is a real change.
    const from = tone === "bell" ? "chime" : "bell";
    const { fake } = await mount({ enabled: true, tone: from as SoundPrefs["tone"], volume: 0.5 });
    await userEvent.click(toneRadio(label));
    expect(patches(fake.sent)).toEqual([{ enabled: true, tone, volume: 0.5 }]);
    expect(fake.prefs.sound.tone).toBe(tone);
  });

  it("offers all three, and exactly three", async () => {
    await mount();
    expect(screen.getAllByRole("radio").map((r) => (r as HTMLInputElement).value)).toEqual(["chime", "soft", "bell"]);
  });

  it("shows the stored tone as the chosen one", async () => {
    await mount({ enabled: true, tone: "soft", volume: 0.5 });
    expect(checked(toneRadio("Soft"))).toBe(true);
    expect(checked(toneRadio("Chime"))).toBe(false);
  });
});

describe("the volume slider", () => {
  it("sends a volume inside 0–1", async () => {
    const { fake } = await mount({ enabled: true, tone: "chime", volume: 0.5 });
    const range = slider();
    expect(range).toBeInstanceOf(HTMLInputElement);
    // The range's own bounds, read off the element rather than restated here.
    expect((range as HTMLInputElement).min).toBe("0");
    expect((range as HTMLInputElement).max).toBe("1");

    // `userEvent` cannot drag a range. `fireEvent.change` is used instead because it sets
    // the value through the native setter React's own value tracker watches — assigning
    // `.value` directly is swallowed by that tracker and delivers no change event at all,
    // which would make this test pass against a control with no handler on it.
    fireEvent.change(range, { target: { value: "0.85" } });

    const sentVolumes = patches(fake.sent).map((p) => p.volume);
    expect(sentVolumes.length, "moving the slider must write").toBeGreaterThan(0);
    for (const v of sentVolumes) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
    expect(sentVolumes.at(-1)).toBeCloseTo(0.85, 6);
    expect(fake.prefs.sound.volume).toBeCloseTo(0.85, 6);
  });

  it.each(["0", "1"])("the ends of the range are sent as-is, not clamped away (%s)", async (value) => {
    const { fake } = await mount({ enabled: true, tone: "chime", volume: 0.5 });
    fireEvent.change(slider(), { target: { value } });
    expect(patches(fake.sent).at(-1)?.volume).toBe(Number(value));
  });

  it("shows the stored volume", async () => {
    await mount({ enabled: true, tone: "chime", volume: 0.25 });
    expect((slider() as HTMLInputElement).value).toBe("0.25");
  });
});

describe("the sample plays what the controls show", () => {
  it.each(["chime", "soft", "bell"] as const)("%s", async (tone) => {
    const { audio } = await mount({ enabled: true, tone, volume: 1 });
    await userEvent.click(sampleButton());
    const recipe = TONE_RECIPES[tone];
    // The pitch of the first partial at repeat 0, derived from the product's own recipe
    // table and pitch ladder rather than from a number copied into this file.
    expect(audio.started[0]?.hz).toBeCloseTo(pitchForRepeat(recipe, 0) * (recipe.partials[0]?.ratio ?? 1), 4);
    // Each recipe has its own partial count, so this also fails if the wrong recipe ran.
    expect(audio.started).toHaveLength(recipe.partials.length);
  });

  it("follows the tone the user just chose, not the one the page loaded with", async () => {
    const { audio } = await mount({ enabled: true, tone: "chime", volume: 1 });
    await userEvent.click(toneRadio("Bell"));
    await userEvent.click(sampleButton());
    const bell = pitchForRepeat(TONE_RECIPES.bell, 0) * (TONE_RECIPES.bell.partials[0]?.ratio ?? 1);
    const chime = pitchForRepeat(TONE_RECIPES.chime, 0) * (TONE_RECIPES.chime.partials[0]?.ratio ?? 1);
    expect(bell, "the fixture is only meaningful if the two tones differ").not.toBeCloseTo(chime, 1);
    expect(audio.started[0]?.hz).toBeCloseTo(bell, 4);
  });

  it("applies the volume the controls show to the peak", async () => {
    const { audio } = await mount({ enabled: true, tone: "soft", volume: 0.25 });
    await userEvent.click(sampleButton());
    const peak = Math.max(...(audio.ramps[0] ?? []).map((p) => p.value));
    expect(peak).toBeCloseTo(TONE_RECIPES.soft.peakGain * 0.25, 6);
  });
});

describe("what `enabled: false` does to the controls below it", () => {
  it("disables the tone and volume controls, as the overlay's toggle does", async () => {
    await mount({ enabled: false, tone: "chime", volume: 0.5 });
    expect(disabled(toneRadio("Chime"))).toBe(true);
    expect(disabled(toneRadio("Soft"))).toBe(true);
    expect(disabled(toneRadio("Bell"))).toBe(true);
    expect(disabled(slider())).toBe(true);
    // The checkbox itself is the way back, so it is never disabled.
    expect(disabled(enableBox())).toBe(false);
  });

  it("enables them again once sounds are on", async () => {
    await mount({ enabled: false, tone: "chime", volume: 0.5 });
    await userEvent.click(enableBox());
    expect(disabled(await screen.findByRole("radio", { name: "Bell" }))).toBe(false);
    expect(disabled(slider())).toBe(false);
  });

  it("the sample still plays while sounds are off: auditioning is not delivering", async () => {
    const { audio } = await mount({ enabled: false, tone: "chime", volume: 0.5 });
    expect(disabled(sampleButton())).toBe(false);
    await userEvent.click(sampleButton());
    expect(audio.started.length).toBeGreaterThan(0);
  });
});

describe("the sample is still not a delivery (AUDIO_SPEC §6.4)", () => {
  it("writes nothing: the only commands are the read and nothing else", async () => {
    const { fake } = await mount();
    fake.sent.length = 0;
    await userEvent.click(sampleButton());
    await userEvent.click(sampleButton());
    expect(fake.sent, "a sample sends no command at all").toEqual([]);
  });
});
