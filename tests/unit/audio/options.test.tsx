// @vitest-environment jsdom
/**
 * The sample button (AUDIO_SPEC §6.4, ADR-0012): `label.playSample`, wired at last.
 *
 * Real here: that a click schedules a tone on the page's own context, that the context is
 * shared across clicks and the pitch rises between them (SD-11, measured in M7), and — the
 * clause that matters most — that **nothing is recorded**: no command is sent, no
 * preference is written, no intervention exists. The sample is the user listening to their
 * own settings, not a delivery.
 *
 * What cannot be tested here, and is an owner check instead: whether the tone is audible and
 * whether it is gentle enough at the default volume. jsdom has no audio; the `AudioContext`
 * below is a recorder, and a recorder cannot hear (AUDIO_SPEC §6).
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { readSoundPrefs, SoundSettings } from "../../../src/ui/options/Sound";

type Started = { hz: number; startSec: number; stopSec: number };

/** A recording stand-in for Web Audio: every node remembers what it was asked to do. */
function installAudio() {
  const started: Started[] = [];
  const ramps: { value: number; atSec: number }[][] = [];
  const contexts: { closed: boolean }[] = [];
  class FakeContext {
    currentTime = 0;
    state = "running";
    destination = {};
    private readonly me: { closed: boolean };
    constructor() {
      this.me = { closed: false };
      contexts.push(this.me);
    }
    createOscillator() {
      const points: { hz: number; at: number }[] = [];
      const node = {
        type: "sine",
        frequency: {
          setValueAtTime: (hz: number, at: number) => points.push({ hz, at }),
        },
        connect: () => undefined,
        disconnect: () => undefined,
        onended: null as (() => void) | null,
        start: (when: number) => {
          node.startedAt = when;
        },
        stop: (when: number) => {
          started.push({ hz: points[0]?.hz ?? 0, startSec: node.startedAt, stopSec: when });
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
      this.me.closed = true;
      return Promise.resolve();
    }
  }
  Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: FakeContext });
  return { started, ramps, contexts };
}

type SoundPrefs = { enabled: boolean; tone: "chime" | "soft" | "bell"; volume: number };

function installChrome(sound: SoundPrefs = { enabled: true, tone: "chime", volume: 0.8 }) {
  const sent: string[] = [];
  const api = {
    runtime: {
      getManifest: () => ({ optional_host_permissions: [] }),
      sendMessage: (message: { id: string; type: string }) => {
        sent.push(message.type);
        return Promise.resolve({ id: message.id, ok: true, data: { prefs: { sound } } });
      },
    },
  };
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: api });
  return { sent };
}

afterEach(cleanup);

describe("the options sample button", () => {
  it("plays a tone on a click, and only on a click", async () => {
    const audio = installAudio();
    installChrome();
    render(<SoundSettings />);
    const button = await screen.findByRole("button", { name: "Play sample sound" });
    expect(audio.started, "nothing sounds merely because the page loaded").toHaveLength(0);
    await userEvent.click(button);
    expect(audio.started.length).toBeGreaterThan(0);
    // The envelope reaches the page's nodes: silence, a peak, a hold, silence.
    const points = audio.ramps[0] ?? [];
    expect(points.at(0)?.value).toBe(0);
    expect(points.at(-1)?.value).toBe(0);
    expect(Math.max(...points.map((p) => p.value))).toBeGreaterThan(0);
  });

  it("shares one context across clicks, and the pitch rises (SD-11)", async () => {
    const audio = installAudio();
    installChrome();
    render(<SoundSettings />);
    const button = await screen.findByRole("button", { name: "Play sample sound" });
    await userEvent.click(button);
    const first = audio.started.length;
    await userEvent.click(button);
    expect(audio.contexts, "one AudioContext, however many samples").toHaveLength(1);
    expect(audio.started[first]?.hz).toBeGreaterThan(audio.started[0]?.hz ?? 0);
    expect(
      (audio.started[first]?.startSec ?? 0) - (audio.started[0]?.startSec ?? 0),
      "and the second is held back by SD-11's two seconds",
    ).toBeGreaterThanOrEqual(2);
  });

  it("applies the stored volume to the peak", async () => {
    const audio = installAudio();
    installChrome({ enabled: true, tone: "soft", volume: 0.25 });
    render(<SoundSettings />);
    await userEvent.click(await screen.findByRole("button", { name: "Play sample sound" }));
    const peak = Math.max(...(audio.ramps[0] ?? []).map((p) => p.value));
    // `soft`'s peak gain is 0.18 and its single partial is at full gain, so a quarter volume
    // is 0.045. Asserted as a relation rather than a magic number: volume multiplies the
    // envelope's peak, and the check is that it is a quarter of what full volume would ask.
    expect(peak).toBeCloseTo(0.18 * 0.25, 6);
  });

  it("records nothing: no command is sent but the one read of preferences", async () => {
    installAudio();
    const chrome = installChrome();
    render(<SoundSettings />);
    const button = await screen.findByRole("button", { name: "Play sample sound" });
    await userEvent.click(button);
    await userEvent.click(button);
    expect(chrome.sent, "the page reads its preferences once and writes nothing").toEqual(["prefs.get"]);
  });

  it("releases the context when the page goes away", async () => {
    const audio = installAudio();
    installChrome();
    const view = render(<SoundSettings />);
    await userEvent.click(await screen.findByRole("button", { name: "Play sample sound" }));
    view.unmount();
    expect(audio.contexts[0]?.closed).toBe(true);
  });

  it("renders nothing at all when the preferences cannot be read", async () => {
    installAudio();
    Object.defineProperty(globalThis, "chrome", {
      configurable: true,
      value: { runtime: { getManifest: () => ({}), sendMessage: () => Promise.reject(new Error("no worker")) } },
    });
    const view = render(<SoundSettings />);
    await Promise.resolve();
    expect(view.container.textContent).toBe("");
  });
});

describe("readSoundPrefs refuses a shape it cannot trust", () => {
  it("accepts a well-formed reply", () => {
    expect(readSoundPrefs({ prefs: { sound: { enabled: true, tone: "bell", volume: 1 } } })).toEqual({
      enabled: true,
      tone: "bell",
      volume: 1,
    });
  });

  it.each([
    ["not an object", 7],
    ["no prefs", {}],
    ["no sound", { prefs: {} }],
    ["an unknown tone", { prefs: { sound: { enabled: true, tone: "trumpet", volume: 1 } } }],
    ["a non-numeric volume", { prefs: { sound: { enabled: true, tone: "bell", volume: "loud" } } }],
    ["a NaN volume", { prefs: { sound: { enabled: true, tone: "bell", volume: Number.NaN } } }],
    ["a missing field", { prefs: { sound: { enabled: true, tone: "bell" } } }],
  ])("rejects %s", (_name, value) => {
    expect(readSoundPrefs(value)).toBeNull();
  });
});
