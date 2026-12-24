// OBSERVATION_SPEC §2.1: the six handlers, their changeInfo test, and AC-20's
// "every listener returns before it touches any other Chrome API".
import { describe, expect, it } from "vitest";
import { createGate } from "../../../src/shell/observation/gate";
import { createHandlers, isObservableChange } from "../../../src/shell/observation/listeners";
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

function rig(session: boolean) {
  const resolver = fakeResolver();
  const gate = createGate({ hasActiveSession: () => Promise.resolve(session) });
  const handlers = createHandlers({ gate, resolver, windowIdNone: WINDOW_ID_NONE });
  return { resolver, gate, handlers };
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
