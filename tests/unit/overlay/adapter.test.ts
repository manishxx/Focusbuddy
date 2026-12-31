/**
 * The shell half of the overlay protocol (API_CONTRACTS §4, OVERLAY_SPEC §2, §3, §8.3).
 *
 * What these tests really prove: the order of the two injection calls, that the nonce is
 * written before call 2, that it is single-use and bound to `tabId` + `documentId`, and
 * which refusal each guard produces. What they cannot prove is anything about a real page —
 * `isTrusted`, the top layer and the host-permission prompt are e2e or owner checks
 * (OVERLAY_SPEC §7).
 */
import { describe, expect, it } from "vitest";
import {
  createOverlayAdapter,
  overlayChannelAvailable,
  overlayLabels,
  parsePending,
  OVERLAY_PENDING_KEY,
  OVERLAY_TTL_MS,
  type OverlayAdapter,
} from "../../../src/shell/adapters/overlay";
import type { InjectError, InjectTarget, Injector } from "../../../src/shell/adapters/inject";
import { memoryKv, type MemoryKv } from "../../../src/shell/storage/memoryKv";
import { defaultPreferences } from "../../../src/core/storage/defaults";

const target = (over: Partial<InjectTarget> = {}): InjectTarget => ({
  tabId: 7,
  origin: "https://news.example.com/*",
  incognito: false,
  excluded: false,
  internal: false,
  ...over,
});

type Rig = {
  adapter: OverlayAdapter;
  session: MemoryKv;
  log: string[];
  configs: unknown[];
  now: { value: number };
};

function rig(over: { injectError?: InjectError; configureError?: InjectError; documentId?: string | null } = {}): Rig {
  const log: string[] = [];
  const configs: unknown[] = [];
  const now = { value: 1_000_000 };
  const session = memoryKv();
  const injector: Injector = {
    inject: (t, files) => {
      log.push(`inject:${t.tabId}:${files.join(",")}`);
      if (over.injectError !== undefined) return Promise.resolve({ ok: false, error: over.injectError });
      const documentId = over.documentId === undefined ? "doc-1" : over.documentId;
      return Promise.resolve(documentId === null ? { ok: true } : { ok: true, documentId });
    },
    configure: (t, documentId, config) => {
      log.push(`configure:${t.tabId}:${documentId}`);
      configs.push(config);
      if (over.configureError !== undefined) return Promise.resolve({ ok: false, error: over.configureError });
      return Promise.resolve({ ok: true });
    },
  };
  let n = 0;
  const adapter = createOverlayAdapter({
    injector,
    session,
    now: () => now.value,
    newNonce: () => `nonce-${++n}`,
    diag: (code) => log.push(`diag:${code}`),
  });
  return { adapter, session, log, configs, now };
}

const labels = overlayLabels(defaultPreferences(), "the budget slides");

const show = (r: Rig, over: Partial<InjectTarget> = {}) =>
  r.adapter.show({ interventionId: "iv-1", target: target(over), countdownSec: 5, labels });

describe("the two-call injection (API_CONTRACTS §4.2–§4.4)", () => {
  it("injects the file, stores the nonce, then configures the SAME documentId", async () => {
    const r = rig();
    const out = await show(r);
    expect(out).toEqual({ ok: true, nonce: "nonce-1" });
    expect(r.log).toEqual(["inject:7:overlay.js", "configure:7:doc-1"]);
    expect(await r.session.get(OVERLAY_PENDING_KEY)).toEqual({
      interventionId: "iv-1",
      nonce: "nonce-1",
      tabId: 7,
      documentId: "doc-1",
      expiresAt: 1_000_000 + OVERLAY_TTL_MS,
      origin: "https://news.example.com/*",
    });
  });

  it("the nonce is stored BEFORE call 2, so a response can never beat its own record", async () => {
    const seen: (string | undefined)[] = [];
    const session = memoryKv();
    const injector: Injector = {
      inject: () => Promise.resolve({ ok: true, documentId: "doc-1" }),
      configure: async () => {
        const stored = parsePending(await session.get(OVERLAY_PENDING_KEY));
        seen.push(stored?.nonce);
        return { ok: true };
      },
    };
    const adapter = createOverlayAdapter({
      injector,
      session,
      now: () => 0,
      newNonce: () => "nonce-1",
    });
    await adapter.show({ interventionId: "iv-1", target: target(), countdownSec: 5, labels });
    expect(seen).toEqual(["nonce-1"]);
  });

  it("the config carries the nonce, the id, the countdown and the resolved text", async () => {
    const r = rig();
    await show(r);
    expect(r.configs).toHaveLength(1);
    const config = r.configs[0] as { nonce: string; interventionId: string; countdownSec: number; labels: unknown };
    expect(config.nonce).toBe("nonce-1");
    expect(config.interventionId).toBe("iv-1");
    expect(config.countdownSec).toBe(5);
    expect(config.labels).toEqual(labels);
  });

  it("no documentId from call 1 means no call 2 at all (an unbound call 2 is T9)", async () => {
    const r = rig({ documentId: null });
    expect(await show(r)).toEqual({ ok: false, refusal: "dismissed" });
    expect(r.log).toEqual(["inject:7:overlay.js", "diag:E_OVERLAY_NO_DOCUMENT"]);
    expect(r.session.keys()).toEqual([]);
  });

  it("T9: a failed call 2 forgets the nonce and reports a dismissal", async () => {
    const r = rig({ configureError: "not_mounted" });
    expect(await show(r)).toEqual({ ok: false, refusal: "dismissed" });
    expect(r.session.keys()).toEqual([]);
  });
});

describe("the refusals the panel is told about (AC-24, OVERLAY_SPEC §2)", () => {
  it.each([
    ["permission_missing", "permission_missing"],
    ["forbidden_target", "unavailable_page"],
    ["not_hardened", "not_hardened"],
    ["failed", "failed"],
  ] as const)("inject error %s becomes refusal %s", async (error, refusal) => {
    // eslint wants an await in every async arrow; the first one is right here.
    const r = rig({ injectError: error });
    expect(await show(r)).toEqual({ ok: false, refusal });
    // Nothing is stored and nothing is configured when the overlay never went up.
    expect(r.session.keys()).toEqual([]);
    expect(r.log).toEqual(["inject:7:overlay.js"]);
  });
});

describe("the nonce (API_CONTRACTS §4.7, OVERLAY_SPEC §8.3)", () => {
  const sender = { tabId: 7, documentId: "doc-1" };

  it("accepts the matching nonce from the right tab and document", async () => {
    const r = rig();
    await show(r);
    const taken = await r.adapter.takeResponse("nonce-1", sender);
    expect(taken?.interventionId).toBe("iv-1");
  });

  it("is single-use: a replay finds nothing", async () => {
    const r = rig();
    await show(r);
    expect(await r.adapter.takeResponse("nonce-1", sender)).not.toBeNull();
    expect(await r.adapter.takeResponse("nonce-1", sender)).toBeNull();
  });

  it("refuses a stale nonce", async () => {
    const r = rig();
    await show(r);
    expect(await r.adapter.takeResponse("nonce-0", sender)).toBeNull();
  });

  it("refuses the right nonce from the wrong document", async () => {
    const r = rig();
    await show(r);
    expect(await r.adapter.takeResponse("nonce-1", { tabId: 7, documentId: "doc-2" })).toBeNull();
  });

  it("refuses the right nonce from the wrong tab", async () => {
    const r = rig();
    await show(r);
    expect(await r.adapter.takeResponse("nonce-1", { tabId: 8, documentId: "doc-1" })).toBeNull();
  });

  it("refuses an expired nonce", async () => {
    const r = rig();
    await show(r);
    r.now.value += OVERLAY_TTL_MS;
    expect(await r.adapter.takeResponse("nonce-1", sender)).toBeNull();
  });

  /**
   * H1: **a refused response must not destroy the live record.** Each case above asserted
   * only that it answers `null`, which is why an unconditional `forget()` ahead of every
   * check passed for a day. The harm is reachable: Chrome may fire an alarm late, so
   * between `expiresAt` and a late `ttlElapsed` the overlay is still on the page with live
   * buttons. A press refused there used to eat the record as well, so the TTL found nothing
   * and recorded no dismissal either, and the intervention settled with neither — the T13
   * instance D-092 was approved to close (OVERLAY_SPEC §8.3, API_CONTRACTS §4.7).
   */
  describe("H1: a refusal leaves the record where it was", () => {
    const stored = async (r: Rig): Promise<string | undefined> =>
      parsePending(await r.session.get(OVERLAY_PENDING_KEY))?.nonce;

    it.each([
      ["a stale nonce", (r: Rig) => r.adapter.takeResponse("nonce-0", sender)],
      ["the wrong document", (r: Rig) => r.adapter.takeResponse("nonce-1", { tabId: 7, documentId: "doc-2" })],
      ["the wrong tab", (r: Rig) => r.adapter.takeResponse("nonce-1", { tabId: 8, documentId: "doc-1" })],
    ])("keeps the record after %s", async (_why, take) => {
      const r = rig();
      await show(r);
      expect(await take(r)).toBeNull();
      expect(await stored(r), "the live record is still there for its real answer").toBe("nonce-1");
      // And it is still the one record a real response consumes.
      expect(await r.adapter.takeResponse("nonce-1", sender)).not.toBeNull();
      expect(await stored(r)).toBeUndefined();
    });

    it("keeps an EXPIRED record, so the TTL can still settle it as dismissed", async () => {
      // Decided deliberately: leaving it standing lets `ttlElapsed` take it and record the
      // dismissal, which is the honest outcome for a user who walked away. Forgetting it
      // loses that outcome, and losing it is the defect. A later press is refused on the
      // same check, so nothing is gained by removing it early.
      const r = rig();
      await show(r);
      r.now.value += OVERLAY_TTL_MS;
      expect(await r.adapter.takeResponse("nonce-1", sender)).toBeNull();
      expect(await stored(r), "the record the TTL will settle").toBe("nonce-1");
      // `remove()` — what `ttlElapsed` calls — can still hand back the intervention it is
      // for, which is the whole mechanism that turns the TTL into a recorded `dismissed`.
      expect((await r.adapter.remove())?.interventionId).toBe("iv-1");
    });

    it("consumes the record on a response that passes every check", async () => {
      // The other half of the same rule: single use is not weakened. The record goes before
      // the caller's own work, so a replay finds nothing however that work ends.
      const r = rig();
      await show(r);
      expect(await stored(r)).toBe("nonce-1");
      expect(await r.adapter.takeResponse("nonce-1", sender)).not.toBeNull();
      expect(await stored(r), "the one response this nonce gets has been given").toBeUndefined();
      expect(await r.adapter.takeResponse("nonce-1", sender)).toBeNull();
    });
  });

  it("refuses everything when there is no pending record", async () => {
    const r = rig();
    expect(await r.adapter.takeResponse("nonce-1", sender)).toBeNull();
  });

  it("a stored record of the wrong shape is no record", () => {
    expect(parsePending({ interventionId: "iv-1", nonce: "n", tabId: 7, documentId: "d" })).toBeNull();
    expect(
      parsePending({ interventionId: "", nonce: "n", tabId: 7, documentId: "d", expiresAt: 1, origin: "o" }),
    ).toBeNull();
    expect(parsePending("nope")).toBeNull();
  });
});

describe("removal (API_CONTRACTS §4.8: a session ending removes the overlay)", () => {
  it("closes the overlay in its own document and forgets the nonce", async () => {
    const r = rig();
    await show(r);
    const removed = await r.adapter.remove();
    expect(removed?.interventionId).toBe("iv-1");
    expect(r.session.keys()).toEqual([]);
    // `null` is the close signal; it goes to the same document, through the same guards.
    expect(r.log).toEqual(["inject:7:overlay.js", "configure:7:doc-1", "configure:7:doc-1"]);
    expect(r.configs[1]).toBeNull();
  });

  it("with nothing pending it does nothing and says so", async () => {
    const r = rig();
    expect(await r.adapter.remove()).toBeNull();
    expect(r.log).toEqual([]);
  });
});

describe("the labels (OVERLAY_SPEC §1.3, §4)", () => {
  it("is generic by default: the task label is not in the page's DOM", () => {
    const prefs = defaultPreferences();
    expect(prefs.overlay.showTaskLabel).toBe(false);
    const text = JSON.stringify(overlayLabels(prefs, "the budget slides"));
    expect(text).not.toContain("budget");
    expect(overlayLabels(prefs, "the budget slides").title).toBe("Back to your session?");
  });

  it("includes the task label only when the user turned it on", () => {
    const prefs = { ...defaultPreferences(), overlay: { ...defaultPreferences().overlay, showTaskLabel: true } };
    expect(overlayLabels(prefs, "the budget slides").title).toBe("Back to the budget slides?");
    // An empty label is not a label: the generic title stands rather than "Back to ?".
    expect(overlayLabels(prefs, "").title).toBe("Back to your session?");
  });

  it("offers the contract's own break and mute durations", () => {
    const l = overlayLabels(defaultPreferences(), "x");
    expect(l.breakOptions.map((o) => o.minutes)).toEqual([5, 10, 15]);
    expect(l.muteOptions.map((o) => o.minutes)).toEqual([15, 60, -1]);
    expect(l.muteOptions[2]?.label).toBe("Rest of session");
  });
});

describe("the overlay channel (ADR-0009, OVERLAY_SPEC §2)", () => {
  const ok = {
    enabled: true,
    hostPermission: true,
    hardened: true,
    target: { origin: "news.example.com", incognito: false, excluded: false, internal: false },
  };

  it("is available when all four conditions hold", () => {
    expect(overlayChannelAvailable(ok)).toBe(true);
  });

  it.each([
    ["the preference is off", { enabled: false }],
    ["the host permission is absent", { hostPermission: false }],
    ["hardening has not resolved", { hardened: false }],
  ])("is absent when %s", (_why, patch) => {
    expect(overlayChannelAvailable({ ...ok, ...patch })).toBe(false);
  });

  it.each([
    ["incognito", { incognito: true }],
    ["an excluded site", { excluded: true }],
    ["a browser page", { internal: true }],
    ["no host at all", { origin: "" }],
  ])("is absent on %s", (_why, patch) => {
    expect(overlayChannelAvailable({ ...ok, target: { ...ok.target, ...patch } })).toBe(false);
  });
});
