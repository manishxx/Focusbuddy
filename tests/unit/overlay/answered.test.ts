/**
 * D-104: **a response given anywhere takes the overlay down.**
 *
 * `tests/unit/overlay/lifecycle.test.ts` proves what `answered()` does. This file proves
 * that it is actually *called* — from `createResponder`, which is the one implementation
 * every surface's response goes through: the side panel and the intervention page (router),
 * the notification's own buttons (`chrome.notifications.onButtonClicked`), and the overlay
 * itself. The hook is the other half of the S1 fix: with `pending` out of `removeStale`'s
 * guard, an intervention answered on another surface would otherwise leave the overlay
 * standing on the page, asking a question that has already been answered, until its TTL.
 *
 * The engine, the repositories and the responder here are the real ones; only Chrome's
 * alarms and the page itself are fakes, as they are in `lifecycle.test.ts`.
 *
 * **D-112, and why this file needed a second kind of test.** Everything here used to call
 * `createResponder` directly, which is the implementation — and the hook was missing from
 * one of its two *instances*. The router builds its own responder for the side panel and
 * the intervention page, and that one had no `onAnswered`, so the surface ADR-0011 names
 * first was the one surface the fix did not reach. A browser measured it; this file could
 * not, because it never went through the router. The last `describe` does.
 */
import { describe, expect, it } from "vitest";
import type { Observation } from "../../../src/core/observation";
import type { SessionInput } from "../../../src/core/session";
import { createResponder } from "../../../src/shell/messaging/respond";
import { createRouter, type SenderInfo } from "../../../src/shell/messaging/router";
import {
  createOverlayLifecycle,
  OVERLAY_TTL_ALARM,
  type LifecycleOverlay,
  type OverlayLifecycle,
} from "../../../src/shell/adapters/overlayLifecycle";
import { DAY16_CHANNELS } from "../policy/helpers";
import { command, engineFor, fakePorts, harness, sessionIdOf, startDraft, T0, MIN } from "../engine/fakes";

const SEC = 1_000;
const DRIFT_SEC = 90;
const TTL = 120_000;
const DRIFTY = "youtube.com";
const ROUTER_ID = "abcdefghijklmnopabcdefghijklmnop";
const panel = (): SenderInfo => ({ id: ROUTER_ID, url: `chrome-extension://${ROUTER_ID}/sidepanel.html` });

const seeing = (at: number): SessionInput => ({
  kind: "observation",
  obs: {
    tabId: 7,
    at,
    flags: { excluded: false, internal: false, placeholder: false, ephemeral: false },
    volatile: { title: "something else", pathHint: "/watch" },
    host: DRIFTY,
  } satisfies Observation,
});

type Rig = {
  life: OverlayLifecycle;
  responder: ReturnType<typeof createResponder>;
  router: ReturnType<typeof createRouter>;
  interventionId: string;
  removals: () => number;
  cleared: () => string[];
  dismissed: () => string[];
  response: () => Promise<string | undefined>;
};

/**
 * A Strict session driven to its first check-in, with the overlay's lifecycle armed for
 * that intervention — i.e. the state the product is in while the overlay is on the page.
 */
async function rig(): Promise<Rig> {
  const h = await harness();
  const ports = fakePorts();
  const engine = engineFor(h, ports, { deliverableChannels: () => DAY16_CHANNELS });
  const start = await engine.enqueue(
    command("session.start", { draft: { ...startDraft.draft, mode: "strict", nextStep: "Outline section 2" } }),
  );
  expect(start.ok).toBe(true);
  const sessionId = sessionIdOf(start);
  h.clock.advance(MIN);
  expect((await engine.enqueue(seeing(T0 + MIN))).ok).toBe(true);
  h.clock.advance(DRIFT_SEC * SEC);
  expect((await engine.enqueue({ kind: "tick" })).ok).toBe(true);
  await engine.run(() => Promise.resolve(undefined));
  const records = (await h.repos.interventions?.listForSession(sessionId)) ?? [];
  const interventionId = records[0]?.id ?? "";
  expect(interventionId, "the check-in this test answers").not.toBe("");

  const cleared: string[] = [];
  const dismissed: string[] = [];
  let removals = 0;
  let record: { interventionId: string } | null = { interventionId };
  const overlay: LifecycleOverlay = {
    pending: () => Promise.resolve(record === null ? null : { ...record, tabId: 7, expiresAt: h.clock.now() + TTL }),
    remove: () => {
      removals += 1;
      const taken = record;
      record = null;
      return Promise.resolve(taken);
    },
  };
  const life = createOverlayLifecycle({
    alarms: { create: () => Promise.resolve(), clear: (name) => (cleared.push(name), Promise.resolve()) },
    overlay,
    now: () => h.clock.now(),
    dismiss: (id) => (dismissed.push(id), Promise.resolve()),
  });
  await life.armTtl(interventionId);

  const responder = createResponder({
    engine: () => Promise.resolve(engine),
    onAnswered: (id) => life.answered(id),
    now: () => h.clock.now(),
  });
  // The router as `sw.ts` builds it: its own responder, which must be given the hook too.
  const router = createRouter({
    runtimeId: ROUTER_ID,
    getURL: (path) => `chrome-extension://${ROUTER_ID}/${path}`,
    engine: () => Promise.resolve(engine),
    onAnswered: (id) => life.answered(id),
    now: () => h.clock.now(),
  });
  return {
    life,
    responder,
    router,
    interventionId,
    removals: () => removals,
    cleared: () => cleared,
    dismissed: () => dismissed,
    response: async () => {
      const all = (await h.repos.interventions?.listForSession(sessionId)) ?? [];
      return all.find((x) => x.id === interventionId)?.response;
    },
  };
}

describe("AC-3: an intervention answered on another surface", () => {
  it("takes the overlay down, and records the user's answer rather than a dismissal", async () => {
    const r = await rig();
    expect(r.life.showingFor()).toBe(r.interventionId);
    // The user answered in the side panel, on the intervention page, or on the
    // notification's own button — all three arrive here.
    expect(await r.responder.respond({ interventionId: r.interventionId, response: "continue" })).toEqual({ ok: true });
    expect(r.removals(), "the overlay must not be left asking an answered question").toBe(1);
    expect(r.cleared(), "and its TTL goes with it").toEqual([OVERLAY_TTL_ALARM]);
    expect(r.life.showingFor()).toBeNull();
    expect(r.dismissed(), "the removal records nothing: the answer is already being recorded").toEqual([]);
    expect(await r.response(), "and what stands on the record is what the user actually said").toBe("continue");
  });

  it("holds for a response that carries a command of its own", async () => {
    // `continue` above records and does nothing else. `break` sends `break.start` first, so
    // this is the case where a command of the user's runs ahead of the record — the response
    // still has to reach the overlay, and still records the answer and not a dismissal.
    const r = await rig();
    expect(await r.responder.respond({ interventionId: r.interventionId, response: "break", breakMinutes: 5 })).toEqual(
      {
        ok: true,
      },
    );
    expect(r.removals()).toBe(1);
    expect(await r.response()).toBe("break");
    expect(r.dismissed()).toEqual([]);
  });

  it("AC-4: leaves the overlay alone when the response is for a different intervention", async () => {
    const r = await rig();
    // An id this session does not have is `not_found` — the response never happens, so
    // nothing is answered and nothing comes down.
    expect(await r.responder.respond({ interventionId: "iv-not-ours", response: "continue" })).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(r.removals()).toBe(0);
    expect(r.life.showingFor()).toBe(r.interventionId);
  });

  it("does not take the overlay down for a response that was refused", async () => {
    // `relevant` is `session.addRelevant`, which this build does not have: the responder
    // answers `not_implemented` and records nothing. Nothing was answered, so the overlay
    // stays — the user still has a question in front of them.
    const r = await rig();
    expect(await r.responder.respond({ interventionId: r.interventionId, response: "relevant" })).toEqual({
      ok: false,
      error: "not_implemented",
    });
    expect(r.removals()).toBe(0);
    expect(r.life.showingFor()).toBe(r.interventionId);
    expect(await r.response()).toBeUndefined();
  });

  it("a build with no overlay at all answers exactly as it did before", async () => {
    // `onAnswered` is optional: every caller that has no overlay to close passes nothing,
    // and the response path must not notice. This is the Day 15 responder, unchanged.
    const h = await harness();
    const ports = fakePorts();
    const engine = engineFor(h, ports);
    const start = await engine.enqueue(
      command("session.start", { draft: { ...startDraft.draft, mode: "gentle", nextStep: "x" } }),
    );
    const sessionId = sessionIdOf(start);
    h.clock.advance(MIN);
    expect((await engine.enqueue(seeing(T0 + MIN))).ok).toBe(true);
    h.clock.advance(DRIFT_SEC * SEC);
    expect((await engine.enqueue({ kind: "tick" })).ok).toBe(true);
    await engine.run(() => Promise.resolve(undefined));
    const records = (await h.repos.interventions?.listForSession(sessionId)) ?? [];
    const id = records[0]?.id ?? "";
    const responder = createResponder({ engine: () => Promise.resolve(engine), now: () => h.clock.now() });
    expect(await responder.respond({ interventionId: id, response: "continue" })).toEqual({ ok: true });
  });
});

describe("D-112: the surface ADR-0011 names first", () => {
  it("an answer sent through the ROUTER, as the side panel sends it, takes the overlay down", async () => {
    const r = await rig();
    expect(r.life.showingFor()).toBe(r.interventionId);
    // Not `responder.respond` — the message the panel actually sends, through the router,
    // which builds a responder of its own. That instance is the one D-112 forgot.
    const reply = await r.router.handle(
      {
        v: 1,
        id: "req-1",
        type: "intervention.respond",
        payload: { interventionId: r.interventionId, response: "continue" },
      },
      panel(),
    );
    expect(reply, "the answer itself still has to be taken").toEqual({ id: "req-1", ok: true });
    expect(r.removals(), "and the overlay must not be left asking a question already answered").toBe(1);
    expect(r.cleared()).toEqual([OVERLAY_TTL_ALARM]);
    expect(r.life.showingFor()).toBeNull();
    expect(r.dismissed(), "nothing is recorded by the removal").toEqual([]);
    expect(await r.response()).toBe("continue");
  });

  it("and a response the router refuses leaves the overlay alone", async () => {
    // B-016's class, at the router: a refusal must not cost the user their overlay. An id
    // the session does not hold is `not_found`, and the overlay is still standing after it.
    const r = await rig();
    const reply = await r.router.handle(
      {
        v: 1,
        id: "req-1",
        type: "intervention.respond",
        payload: { interventionId: "iv-not-here", response: "continue" },
      },
      panel(),
    );
    expect(reply.ok ? "ok" : reply.error).toBe("not_found");
    expect(r.removals()).toBe(0);
    expect(r.life.showingFor()).toBe(r.interventionId);
  });
});
