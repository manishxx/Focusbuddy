/**
 * B-002 / FEASIBILITY known gap 4: **two concurrent deliveries produce one
 * `createDocument` call.**
 *
 * This is the one piece of Day 17 that was a known defect before any code was written. The
 * Day 2 spike's `ensureOffscreen` had no in-flight guard; FEASIBILITY item 10's
 * recommendation and known gap 4 say so twice, and Day 5's list of spike patterns that must
 * not carry into production puts it fourth. So this file is the test that fails without the
 * guard, and the negative control for it is in the task report.
 *
 * It also covers the rest of `createOffscreenAudio`: that a creation which *rejects* is not
 * a failure (SD-4 — Chrome allows one document per profile and rejects the second), that the
 * round trip is what actually decides whether a sound happened, and that the guard survives
 * Chrome closing the document after 30 s of silence.
 */
import { describe, expect, it } from "vitest";
import { createOffscreenAudio, soundChannelAvailable, supportsOffscreen } from "../../../src/shell/adapters/sound";
import { readPlaySound, PLAY_SOUND } from "../../../src/offscreen/protocol";
import type { Preferences } from "../../../src/core/types";

const SOUND: Preferences["sound"] = { enabled: true, tone: "chime", volume: 0.8 };

/** A deferred promise, so a test can hold `createDocument` open across two callers. */
function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function rig(options: { sound?: Preferences["sound"]; reply?: unknown } = {}) {
  const calls = { create: 0, send: 0 };
  const sent: unknown[] = [];
  let gate: ReturnType<typeof deferred<void>> | null = null;
  const adapter = createOffscreenAudio({
    createDocument: () => {
      calls.create += 1;
      gate = deferred<void>();
      return gate.promise;
    },
    send: (message) => {
      calls.send += 1;
      sent.push(message);
      return Promise.resolve(
        options.reply ?? { ok: true, tone: "chime", pitchHz: 523.25, startSec: 1, contextState: "running" },
      );
    },
    prefs: () => Promise.resolve(options.sound ?? SOUND),
  });
  return {
    adapter,
    calls,
    sent,
    /** Lets the pending `createDocument` finish. */
    finish: () => gate?.resolve(),
    fail: (error: unknown) => gate?.reject(error),
  };
}

/** Lets every already-queued microtask run, without resolving the creation. */
const settleMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
};

describe("B-002: the in-flight guard over createDocument", () => {
  it("calls createDocument ONCE for two concurrent deliveries", async () => {
    const r = rig();
    // Both deliveries are started before either can finish: this is the race, and "check
    // whether a document exists, then create one" is the code that loses it.
    const first = r.adapter.play();
    const second = r.adapter.play();
    await settleMicrotasks();
    expect(r.calls.create).toBe(1);
    r.finish();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual({ ok: true });
    expect(b).toEqual({ ok: true });
    // One document, but two sounds: the guard is about the document, not about the tone.
    expect(r.calls.create).toBe(1);
    expect(r.calls.send).toBe(2);
    expect(r.adapter.creations()).toBe(1);
  });

  it("calls createDocument once for ten concurrent deliveries", async () => {
    const r = rig();
    const all = Array.from({ length: 10 }, () => r.adapter.play());
    await settleMicrotasks();
    expect(r.calls.create).toBe(1);
    r.finish();
    expect(await Promise.all(all)).toEqual(Array.from({ length: 10 }, () => ({ ok: true })));
    expect(r.calls.create).toBe(1);
  });

  it("every concurrent caller waits for the one creation before sending", async () => {
    const r = rig();
    const first = r.adapter.play();
    const second = r.adapter.play();
    await settleMicrotasks();
    // Nothing has been sent: a message to a document that does not exist yet is the bug
    // the guard's *await* half prevents, as against its *dedup* half.
    expect(r.calls.send).toBe(0);
    r.finish();
    await Promise.all([first, second]);
    expect(r.calls.send).toBe(2);
  });

  it("clears the promise when it settles, so a later delivery creates again (Chrome's 30 s close)", async () => {
    const r = rig();
    const first = r.adapter.play();
    await settleMicrotasks();
    r.finish();
    await first;
    // Chrome has since closed the document for being quiet. A guard cached for the life of
    // the worker would never create another one, and every check-in after the first quiet
    // half-minute would send into nothing (AUDIO_SPEC §3).
    const second = r.adapter.play();
    await settleMicrotasks();
    expect(r.calls.create).toBe(2);
    r.finish();
    expect(await second).toEqual({ ok: true });
  });

  it("treats a rejected creation as success: one document per profile is the expected answer (SD-4)", async () => {
    const r = rig();
    const play = r.adapter.play();
    await settleMicrotasks();
    r.fail(new Error("Only a single offscreen document may be created."));
    // The round trip, not the creation, is what says whether a sound happened. A document
    // that really is there answers, and the delivery stands.
    expect(await play).toEqual({ ok: true });
    expect(r.calls.send).toBe(1);
  });

  it("a creation that rejected AND a document that does not answer is a refusal, not a claim", async () => {
    const calls = { create: 0 };
    const adapter = createOffscreenAudio({
      createDocument: () => {
        calls.create += 1;
        return Promise.reject(new Error("something else entirely"));
      },
      send: () => Promise.reject(new Error("Could not establish connection.")),
      prefs: () => Promise.resolve(SOUND),
    });
    expect(await adapter.play()).toEqual({ ok: false, refusal: "unavailable" });
    expect(calls.create).toBe(1);
  });
});

describe("what the adapter reports, and what it sends", () => {
  it("sends the tone and volume from preferences, read at the moment of delivery", async () => {
    const r = rig({ sound: { enabled: true, tone: "bell", volume: 0.25 } });
    const play = r.adapter.play();
    await settleMicrotasks();
    r.finish();
    await play;
    expect(r.sent).toEqual([{ kind: PLAY_SOUND, tone: "bell", volume: 0.25 }]);
    // And the document would accept exactly that, which is the contract checked from both ends.
    expect(readPlaySound(r.sent[0])).toEqual({ kind: PLAY_SOUND, tone: "bell", volume: 0.25 });
  });

  it("refuses without creating anything when the preference is off", async () => {
    const r = rig({ sound: { enabled: false, tone: "chime", volume: 1 } });
    expect(await r.adapter.play()).toEqual({ ok: false, refusal: "disabled" });
    expect(r.calls.create).toBe(0);
    expect(r.calls.send).toBe(0);
  });

  it("reports `unavailable` when the document says its context will not run", async () => {
    const r = rig({ reply: { ok: false, reason: "no_audio" } });
    const play = r.adapter.play();
    await settleMicrotasks();
    r.finish();
    expect(await play).toEqual({ ok: false, refusal: "unavailable" });
  });

  it("reports `failed` for a reply it cannot read: an unreadable answer is not a delivery", async () => {
    const r = rig({ reply: { ok: true, tone: "trumpet" } });
    const play = r.adapter.play();
    await settleMicrotasks();
    r.finish();
    expect(await play).toEqual({ ok: false, refusal: "failed" });
  });

  it("reports `failed` when the preferences cannot be read", async () => {
    const adapter = createOffscreenAudio({
      createDocument: () => Promise.resolve(),
      send: () => Promise.resolve({ ok: true, tone: "chime", pitchHz: 1, startSec: 0, contextState: "running" }),
      prefs: () => Promise.reject(new Error("storage_unavailable")),
    });
    expect(await adapter.play()).toEqual({ ok: false, refusal: "failed" });
  });
});

describe("whether the channel is there at all (AUDIO_SPEC §4)", () => {
  it("needs both the preference and the API", () => {
    expect(soundChannelAvailable({ enabled: true, offscreenSupported: true })).toBe(true);
    expect(soundChannelAvailable({ enabled: false, offscreenSupported: true })).toBe(false);
    expect(soundChannelAvailable({ enabled: true, offscreenSupported: false })).toBe(false);
  });

  it("the version gate is true for every Chrome this extension can install on", () => {
    // `minimum_chrome_version` is 120 and the offscreen API shipped in 109.
    expect(supportsOffscreen("Mozilla/5.0 (Macintosh) Chrome/159.0.8154.113 Safari/537.36")).toBe(true);
    expect(supportsOffscreen("Mozilla/5.0 HeadlessChrome/120.0.0.0 Safari/537.36")).toBe(true);
    expect(supportsOffscreen("Mozilla/5.0 Chrome/108.0.0.0 Safari/537.36")).toBe(false);
    expect(supportsOffscreen("Mozilla/5.0 (Macintosh) Safari/537.36")).toBe(false);
  });
});
