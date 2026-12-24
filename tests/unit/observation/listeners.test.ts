// OBSERVATION_SPEC §2.1: the six handlers, their changeInfo test, and AC-20's
// "every listener returns before it touches any other Chrome API".
import { describe, expect, it } from "vitest";
import { createGate } from "../../../src/shell/observation/gate";
import { createHandlers, isObservableChange } from "../../../src/shell/observation/listeners";
import type { AttentionTracker } from "../../../src/shell/observation/attention";
import type { Resolver } from "../../../src/shell/observation/resolver";
import { WINDOW_ID_NONE } from "./fakes";

function fakeResolver(): Resolver & { log: string[] } {
  const log: string[] = [];
  return {
    log,
    resolve: () => log.push("resolve"),
    focusChanged: (f) => log.push(`focus:${String(f)}`),
    forgetTab: (id) => log.push(`forgetTab:${id}`),
    forgetWindow: (id) => log.push(`forgetWindow:${id}`),
    clearAll: () => log.push("clearAll"),
    settled: () => Promise.resolve(),
    stats: () => ({ dedup: 0, focused: true }),
  };
}

function fakeAttention(): AttentionTracker & { log: string[] } {
  const log: string[] = [];
  return {
    log,
    focusChanged: (f) => log.push(`focus:${String(f)}`),
    reset: () => log.push("reset"),
    settled: () => Promise.resolve(),
    stats: () => ({ reported: true, pending: false }),
  };
}

/**
 * `session: true` is an ACTIVE session (both gates on), `false` is no session at all
 * (both off). `"paused"` is the case D-036 M3 added: a session exists, so attention is
 * reported, but nothing is recorded.
 */
function rig(session: boolean | "paused") {
  const resolver = fakeResolver();
  const attention = fakeAttention();
  const flags = { recording: session === true, present: session !== false };
  const gate = createGate({ readSession: () => Promise.resolve(flags) });
  const handlers = createHandlers({ gate, resolver, attention, windowIdNone: WINDOW_ID_NONE });
  return { resolver, attention, gate, handlers };
}

describe("isObservableChange (the changeInfo test)", () => {
  it("accepts url, title and status complete", () => {
    expect(isObservableChange({ url: "https://a.example/x" })).toBe(true);
    expect(isObservableChange({ title: "New" })).toBe(true);
    expect(isObservableChange({ status: "complete" })).toBe(true);
  });

  it("ignores every other key", () => {
    for (const change of [
      { status: "loading" },
      { favIconUrl: "https://a.example/f.ico" },
      { audible: true },
      { mutedInfo: { muted: true } },
      { pinned: true },
      { discarded: false },
      { groupId: 3 },
      {},
    ]) {
      expect(isObservableChange(change), JSON.stringify(change)).toBe(false);
    }
  });
});

describe("with an ACTIVE session the handlers resolve", () => {
  it("onActivated, onUpdated, onReplaced, onRemoved, onFocusChanged, onWindowRemoved", () => {
    const r = rig(true);
    r.handlers.onActivated({ tabId: 5, windowId: 1 });
    r.handlers.onUpdated(5, { url: "https://a.example/x" });
    r.handlers.onUpdated(5, { status: "loading" });
    r.handlers.onReplaced(9, 5);
    r.handlers.onRemoved(9);
    r.handlers.onFocusChanged(2);
    r.handlers.onFocusChanged(WINDOW_ID_NONE);
    r.handlers.onWindowRemoved(2);
    expect(r.resolver.log).toEqual([
      "resolve",
      "resolve",
      // the "loading" update produced nothing
      "forgetTab:5",
      "resolve",
      "forgetTab:9",
      "resolve",
      "focus:true",
      "resolve",
      "focus:false",
      "forgetWindow:2",
      "resolve",
    ]);
  });

  it("onReplaced drops the OLD tab's dedup entry (prerender swap, T21)", () => {
    const r = rig(true);
    r.handlers.onReplaced(42, 7);
    expect(r.resolver.log).toEqual(["forgetTab:7", "resolve"]);
  });
});

describe("AC-20: with the gate off every handler returns immediately", () => {
  it("no resolver call at all, once the gate has read storage", async () => {
    const r = rig(false);
    expect(await r.gate.isOn()).toBe(false);
    r.handlers.onActivated({ tabId: 5, windowId: 1 });
    r.handlers.onUpdated(5, { url: "https://a.example/x", title: "x", status: "complete" });
    r.handlers.onReplaced(9, 5);
    r.handlers.onRemoved(9);
    r.handlers.onFocusChanged(2);
    r.handlers.onFocusChanged(WINDOW_ID_NONE);
    r.handlers.onWindowRemoved(2);
    expect(r.resolver.log).toEqual([]);
    expect(r.gate.reads()).toBe(1);
  });

  it("while the gate is still unknown the handlers resolve, and the resolver does the read", () => {
    const r = rig(false);
    r.handlers.onActivated({ tabId: 5, windowId: 1 });
    // The gate read happens inside resolver.resolve(), not in the handler.
    expect(r.resolver.log).toEqual(["resolve"]);
    expect(r.gate.reads()).toBe(0);
  });
});

describe("ATTENTION_SPEC §3.1: the attention tracker is told, separately from the resolver", () => {
  it("WINDOW_ID_NONE stops resolution at once AND starts the 2 s debounce", async () => {
    const r = rig(true);
    await r.gate.isOn();
    r.resolver.log.length = 0;
    r.handlers.onFocusChanged(WINDOW_ID_NONE);
    // Observation stops immediately; the reducer input is the tracker's business.
    expect(r.resolver.log).toEqual(["focus:false"]);
    expect(r.attention.log).toEqual(["focus:false"]);
  });

  it("a real window id reports the regain and resolves", async () => {
    const r = rig(true);
    await r.gate.isOn();
    r.resolver.log.length = 0;
    r.handlers.onFocusChanged(5);
    expect(r.resolver.log).toEqual(["focus:true", "resolve"]);
    expect(r.attention.log).toEqual(["focus:true"]);
  });

  it("with no session at all nothing is told anything (AC-20)", () => {
    const r = rig(false);
    r.gate.set({ recording: false, present: false });
    r.handlers.onFocusChanged(WINDOW_ID_NONE);
    r.handlers.onFocusChanged(5);
    expect(r.attention.log).toEqual([]);
    expect(r.resolver.log).toEqual([]);
    expect(r.gate.reads()).toBe(0);
  });

  it("D-036 M3: a PAUSED session still reports focus, and still records nothing", async () => {
    const r = rig("paused");
    r.gate.set({ recording: false, present: true });
    r.handlers.onFocusChanged(WINDOW_ID_NONE);
    r.handlers.onFocusChanged(5);
    await Promise.resolve();
    // The device's raw signals are facts about the device, and the continue prompt and
    // the absence clock are built on them. Before the split this handler returned at
    // the recording gate and the reducer's PAUSED focus branch was unreachable.
    expect(r.attention.log).toEqual(["focus:false", "focus:true"]);
    expect(r.resolver.log).toEqual([]);
  });

  it("D-036 M3: while the gate is unknown the focus event waits for the one read", async () => {
    const r = rig("paused");
    r.handlers.onFocusChanged(WINDOW_ID_NONE);
    // Nothing synchronously: the single existence read decides, and it is shared.
    expect(r.attention.log).toEqual([]);
    expect(await r.gate.isPresent()).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(r.attention.log).toEqual(["focus:false"]);
    // The resolver is told at once, as it has been since Day 09: it is "stop
    // resolving", not a storage read, and the gate inside `resolve()` still decides.
    expect(r.resolver.log).toEqual(["focus:false"]);
    expect(r.gate.reads()).toBe(1);
  });

  it("the tracker is optional (Day 09 behaviour is unchanged without it)", async () => {
    const resolver = fakeResolver();
    const gate = createGate({ readSession: () => Promise.resolve({ recording: true, present: true }) });
    const handlers = createHandlers({ gate, resolver, windowIdNone: WINDOW_ID_NONE });
    await gate.isOn();
    resolver.log.length = 0;
    handlers.onFocusChanged(WINDOW_ID_NONE);
    handlers.onFocusChanged(3);
    expect(resolver.log).toEqual(["focus:false", "focus:true", "resolve"]);
  });
});
