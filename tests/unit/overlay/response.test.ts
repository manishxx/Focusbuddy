/**
 * `overlay.response` → action and record (API_CONTRACTS §4.7, §4.8).
 *
 * All real: the handler is pure dispatch over injected dependencies. The point being
 * pinned is that a response given on the overlay goes through the **same**
 * `intervention.respond` the panel and the notification buttons use — so it cannot come to
 * mean something different — and that `dismissed`, which that shared implementation
 * refuses by design, is recorded here without overwriting a real answer (D-079).
 */
import { describe, expect, it } from "vitest";
import { createOverlayResponseHandler, type OverlayPending } from "../../../src/shell/adapters/overlay";
import type { Engine } from "../../../src/shell/engine/engine";
import type { InterventionRecord } from "../../../src/core/types";

const pending: OverlayPending = {
  interventionId: "iv-1",
  nonce: "n",
  tabId: 7,
  documentId: "doc-1",
  expiresAt: 1,
  origin: "https://news.example.com/*",
};

const record = (over: Partial<InterventionRecord> = {}): InterventionRecord => ({
  sessionId: "s-1",
  id: "iv-1",
  episodeId: "ep-1",
  level: 3,
  createdAt: 10,
  deliveredVia: ["badge", "panel", "notification"],
  ...over,
});

function rig(
  over: { records?: InterventionRecord[]; noEngine?: boolean; respond?: { ok: false; error: "not_found" } } = {},
) {
  const sent: unknown[] = [];
  const written: InterventionRecord[] = [];
  const records = over.records ?? [record()];
  const engine = {
    run: <T>(job: (repos: unknown) => Promise<T>): Promise<T> =>
      job({
        active: { get: () => Promise.resolve({ state: { session: { id: "s-1" } } }) },
        interventions: {
          listForSession: () => Promise.resolve(records),
          put: (r: InterventionRecord) => {
            written.push(r);
            return Promise.resolve({ ok: true });
          },
        },
      }),
  } as unknown as Engine;
  const handler = createOverlayResponseHandler({
    respond: (payload) => {
      sent.push(payload);
      return Promise.resolve(over.respond ?? { ok: true });
    },
    engine: () => Promise.resolve(over.noEngine === true ? null : engine),
    now: () => 500,
  });
  return { handler, sent, written };
}

describe("the five responses that are actions", () => {
  it.each(["back", "continue", "break", "mute", "stop"] as const)(
    "%s goes to intervention.respond",
    async (response) => {
      const r = rig();
      expect(await r.handler.handle(pending, { interventionId: "iv-1", response })).toEqual({ ok: true });
      expect(r.sent).toEqual([{ interventionId: "iv-1", response }]);
    },
  );

  it("carries the chip's duration through, for the shared handler to range-check", async () => {
    const r = rig();
    await r.handler.handle(pending, { interventionId: "x", response: "break", breakMinutes: 10 });
    await r.handler.handle(pending, { interventionId: "x", response: "mute", muteMinutes: -1 });
    expect(r.sent).toEqual([
      { interventionId: "iv-1", response: "break", breakMinutes: 10 },
      { interventionId: "iv-1", response: "mute", muteMinutes: -1 },
    ]);
  });

  it("names the intervention the NONCE was minted for, never the payload's", async () => {
    const r = rig();
    await r.handler.handle({ ...pending, interventionId: "iv-9" }, { interventionId: "iv-1", response: "back" });
    expect(r.sent).toEqual([{ interventionId: "iv-9", response: "back" }]);
  });

  it("passes the shared handler's refusal straight back", async () => {
    const r = rig({ respond: { ok: false, error: "not_found" } });
    expect(await r.handler.handle(pending, { interventionId: "iv-1", response: "back" })).toEqual({
      ok: false,
      error: "not_found",
    });
  });

  it("a response outside the contract's set is invalid_argument, and acts on nothing", async () => {
    const r = rig();
    expect(await r.handler.handle(pending, { interventionId: "iv-1", response: "ignored" })).toEqual({
      ok: false,
      error: "invalid_argument",
    });
    expect(r.sent).toEqual([]);
    expect(r.written).toEqual([]);
  });

  it("a payload that is not an object is invalid_message", async () => {
    const r = rig();
    expect(await r.handler.handle(pending, 7)).toEqual({ ok: false, error: "invalid_message" });
  });
});

describe("dismissed is recorded, not acted on (API_CONTRACTS §4.8)", () => {
  it("writes the outcome and sends no command", async () => {
    const r = rig();
    expect(await r.handler.handle(pending, { interventionId: "iv-1", response: "dismissed" })).toEqual({ ok: true });
    expect(r.sent).toEqual([]);
    expect(r.written).toEqual([record({ response: "dismissed", respondedAt: 500 })]);
  });

  it("D-079: it never overwrites an answer the user actually gave", async () => {
    const r = rig({ records: [record({ response: "back", respondedAt: 100 })] });
    await r.handler.dismiss("iv-1");
    expect(r.written).toEqual([]);
  });

  it("an unknown intervention writes nothing and still reports success", async () => {
    const r = rig({ records: [] });
    expect(await r.handler.handle(pending, { interventionId: "iv-1", response: "dismissed" })).toEqual({ ok: true });
    expect(r.written).toEqual([]);
  });

  it("no readable storage is not a failed dismissal: there is nothing to record against", async () => {
    const r = rig({ noEngine: true });
    expect(await r.handler.handle(pending, { interventionId: "iv-1", response: "dismissed" })).toEqual({ ok: true });
    expect(r.written).toEqual([]);
  });
});
