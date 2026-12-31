/**
 * The `overlay` sender class and `overlay.response` (API_CONTRACTS §2, §4.7;
 * OVERLAY_SPEC §8.3).
 *
 * Every assertion here is real: the router is pure message handling over injected
 * dependencies, and nothing in it needs a browser. What it does **not** cover is whether
 * Chrome really sets `sender.documentId` and `sender.frameId` the way §2 assumes — that is
 * a platform fact (confirmed for `sender.url` on Day 05, V2) and the e2e's to re-confirm.
 */
import { describe, expect, it } from "vitest";
import { createRouter, isOverlaySender, senderTabId, type SenderInfo } from "../../../src/shell/messaging/router";
import type { Engine } from "../../../src/shell/engine/engine";
import type { OverlayPending } from "../../../src/shell/adapters/overlay";

const RUNTIME_ID = "abcdefghijklmnopabcdefghijklmnop";
const getURL = (path: string) => `chrome-extension://${RUNTIME_ID}/${path}`;

const pending: OverlayPending = {
  interventionId: "iv-1",
  nonce: "nonce-1",
  tabId: 7,
  documentId: "doc-1",
  expiresAt: 9_999_999_999,
  origin: "https://news.example.com/*",
};

const overlaySender: SenderInfo = { id: RUNTIME_ID, tab: { id: 7 }, frameId: 0, documentId: "doc-1" };
const pageSender: SenderInfo = { id: RUNTIME_ID, url: getURL("sidepanel.html") };

function rig(
  over: { take?: (nonce: string, s: { tabId?: number; documentId?: string }) => OverlayPending | null } = {},
) {
  const log: string[] = [];
  const router = createRouter({
    runtimeId: RUNTIME_ID,
    getURL,
    // The overlay path never reaches the engine; a build with no storage must still answer.
    engine: () => Promise.reject<Engine>(new Error("no storage")),
    overlay: {
      takeResponse: (nonce, s) => {
        log.push(`take:${nonce}:${String(s.tabId)}:${String(s.documentId)}`);
        const take = over.take ?? ((n: string) => (n === pending.nonce ? pending : null));
        return Promise.resolve(take(nonce, s));
      },
      respond: (p, payload) => {
        log.push(`respond:${p.interventionId}:${JSON.stringify(payload)}`);
        return Promise.resolve({ ok: true });
      },
    },
  });
  return { router, log };
}

const envelope = (over: Record<string, unknown> = {}) => ({
  v: 1,
  id: "msg-1",
  type: "overlay.response",
  nonce: "nonce-1",
  payload: { interventionId: "iv-1", response: "continue" },
  ...over,
});

describe("the overlay sender class (API_CONTRACTS §2)", () => {
  it("is a tab's top frame, from this extension, with a documentId", () => {
    expect(isOverlaySender(overlaySender, RUNTIME_ID)).toBe(true);
  });

  it.each<[string, SenderInfo]>([
    ["another extension", { ...overlaySender, id: "other" }],
    ["no tab (the worker, the offscreen doc, an extension page)", { id: RUNTIME_ID, frameId: 0, documentId: "d" }],
    ["a subframe", { ...overlaySender, frameId: 1 }],
    ["no frameId at all", { id: RUNTIME_ID, tab: { id: 7 }, documentId: "d" }],
    ["no documentId", { id: RUNTIME_ID, tab: { id: 7 }, frameId: 0 }],
    ["an empty documentId", { ...overlaySender, documentId: "" }],
  ])("is not %s", (_why, sender) => {
    expect(isOverlaySender(sender, RUNTIME_ID)).toBe(false);
  });

  it("reads the tab id without trusting the sender's shape", () => {
    expect(senderTabId(overlaySender)).toBe(7);
    expect(senderTabId({ ...overlaySender, tab: { id: "7" } })).toBeUndefined();
    expect(senderTabId({ ...overlaySender, tab: "a tab, honest" })).toBeUndefined();
  });
});

describe("who may send what (API_CONTRACTS §2)", () => {
  it("the overlay's response is accepted and acted on", async () => {
    const r = rig();
    expect(await r.router.handle(envelope(), overlaySender)).toEqual({ id: "msg-1", ok: true });
    expect(r.log).toEqual(["take:nonce-1:7:doc-1", 'respond:iv-1:{"interventionId":"iv-1","response":"continue"}']);
  });

  it("an extension page may NOT send overlay.response", async () => {
    const r = rig();
    expect(await r.router.handle(envelope(), pageSender)).toEqual({
      id: "msg-1",
      ok: false,
      error: "forbidden_sender",
    });
    expect(r.log).toEqual([]);
  });

  it("the overlay may send overlay.response and nothing else", async () => {
    const r = rig();
    const out = await r.router.handle(envelope({ type: "session.stop", payload: {} }), overlaySender);
    expect(out).toEqual({ id: "msg-1", ok: false, error: "forbidden_sender" });
  });

  it("a page, or anything with no class at all, is refused before the envelope is read", async () => {
    const r = rig();
    const out = await r.router.handle(envelope(), { id: RUNTIME_ID, url: "https://evil.example/sidepanel.html" });
    expect(out).toEqual({ id: "msg-1", ok: false, error: "forbidden_sender" });
    expect(r.log).toEqual([]);
  });
});

describe("the nonce, as the router sees it (OVERLAY_SPEC §8.3)", () => {
  it("a response with no nonce is forbidden_sender, not a silent drop", async () => {
    const r = rig();
    const message: Record<string, unknown> = envelope();
    delete message.nonce;
    expect(await r.router.handle(message, overlaySender)).toEqual({
      id: "msg-1",
      ok: false,
      error: "forbidden_sender",
    });
  });

  it("a stale nonce, a replay and the wrong document all read forbidden_sender", async () => {
    const r = rig({ take: () => null });
    expect(await r.router.handle(envelope({ nonce: "nonce-0" }), overlaySender)).toEqual({
      id: "msg-1",
      ok: false,
      error: "forbidden_sender",
    });
  });

  it("a valid nonce is not a licence to answer another intervention", async () => {
    const r = rig();
    const out = await r.router.handle(
      envelope({ payload: { interventionId: "iv-2", response: "stop" } }),
      overlaySender,
    );
    expect(out).toEqual({ id: "msg-1", ok: false, error: "forbidden_sender" });
    // The nonce was still consumed: a wrong answer does not get a second try.
    expect(r.log).toEqual(["take:nonce-1:7:doc-1"]);
  });

  it("a payload that is not an object is invalid_message", async () => {
    const r = rig();
    expect(await r.router.handle(envelope({ payload: "back" }), overlaySender)).toEqual({
      id: "msg-1",
      ok: false,
      error: "invalid_message",
    });
  });

  it("a build with no overlay refuses overlay.response, as it did before Day 16", async () => {
    const router = createRouter({
      runtimeId: RUNTIME_ID,
      getURL,
      engine: () => Promise.reject<Engine>(new Error("no storage")),
    });
    expect(await router.handle(envelope(), overlaySender)).toEqual({
      id: "msg-1",
      ok: false,
      error: "forbidden_sender",
    });
  });
});
