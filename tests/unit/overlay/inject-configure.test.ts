/**
 * Call 2 of the overlay protocol (API_CONTRACTS §4.4, SECURITY T9, OVERLAY_SPEC §8.5).
 *
 * The Day 09 guards are already tested in `tests/unit/engine/inject.test.ts`, which belongs
 * to that day's work; this file covers only what Day 16 added — that `configure` runs the
 * **same three guards** rather than a shortcut, and that a document which is not there any
 * more fails instead of landing somewhere else.
 *
 * Real here: the guard order and the outcomes. Not here: that Chrome's `documentIds`
 * targeting really refuses a navigated document. That is the platform fact T9 rests on and
 * the e2e navigation-race test is the only thing that can show it.
 */
import { describe, expect, it } from "vitest";
import { applyOverlayConfig, createInjector, type InjectTarget } from "../../../src/shell/adapters/inject";

const target = (over: Partial<InjectTarget> = {}): InjectTarget => ({
  tabId: 5,
  origin: "https://docs.example.com/*",
  incognito: false,
  excluded: false,
  internal: false,
  ...over,
});

function rig(
  over: {
    hardened?: boolean;
    allowed?: boolean;
    result?: unknown;
    throws?: boolean;
    noConfig?: boolean;
  } = {},
) {
  const log: string[] = [];
  const diag: string[] = [];
  const injector = createInjector({
    readyHardened: Promise.resolve(over.hardened !== false),
    contains: (origin) => {
      log.push(`contains:${origin}`);
      return Promise.resolve(over.allowed !== false);
    },
    executeFiles: () => Promise.resolve([{ documentId: "doc-1" }]),
    ...(over.noConfig === true
      ? {}
      : {
          executeConfig: (tabId, documentId, config) => {
            log.push(`configure:${tabId}:${documentId}:${JSON.stringify(config)}`);
            if (over.throws === true) return Promise.reject(new Error("no such document"));
            return Promise.resolve([{ result: over.result === undefined ? "ok" : over.result }]);
          },
        }),
    diag: (code) => diag.push(code),
  });
  return { injector, log, diag };
}

describe("configure runs the same three guards", () => {
  it("hands the config to the named document when all three pass", async () => {
    const r = rig();
    expect(await r.injector.configure(target(), "doc-1", { nonce: "n" })).toEqual({ ok: true });
    expect(r.log).toEqual(["contains:https://docs.example.com/*", 'configure:5:doc-1:{"nonce":"n"}']);
  });

  it("refuses before hardening has resolved (R7), touching nothing", async () => {
    const r = rig({ hardened: false });
    expect(await r.injector.configure(target(), "doc-1", {})).toEqual({ ok: false, error: "not_hardened" });
    expect(r.log).toEqual([]);
  });

  it.each([
    ["incognito", { incognito: true }],
    ["an excluded site", { excluded: true }],
    ["a browser page", { internal: true }],
    ["no origin", { origin: "" }],
  ])("refuses %s as a forbidden target", async (_why, patch) => {
    const r = rig();
    expect(await r.injector.configure(target(patch), "doc-1", {})).toEqual({
      ok: false,
      error: "forbidden_target",
    });
    expect(r.log).toEqual([]);
  });

  it("re-checks the host permission, so one revoked between the calls stops call 2", async () => {
    const r = rig({ allowed: false });
    expect(await r.injector.configure(target(), "doc-1", {})).toEqual({ ok: false, error: "permission_missing" });
    expect(r.diag).toEqual(["E_INJECT_NO_PERMISSION"]);
  });

  it("an empty documentId is a forbidden target: call 2 is never unbound", async () => {
    const r = rig();
    expect(await r.injector.configure(target(), "", {})).toEqual({ ok: false, error: "forbidden_target" });
  });
});

describe("T9: the document is the one call 1 returned, or nothing", () => {
  it("a document with no overlay in it reports not_mounted", async () => {
    const r = rig({ result: "no_overlay" });
    expect(await r.injector.configure(target(), "doc-1", {})).toEqual({ ok: false, error: "not_mounted" });
    expect(r.diag).toEqual(["E_INJECT_FAILED"]);
  });

  it("a rejected call — the document has gone — is the same race from the other side", async () => {
    const r = rig({ throws: true });
    expect(await r.injector.configure(target(), "doc-1", {})).toEqual({ ok: false, error: "not_mounted" });
  });

  it("a build with no configure dependency says `failed` rather than pretending", async () => {
    const r = rig({ noConfig: true });
    expect(await r.injector.configure(target(), "doc-1", {})).toEqual({ ok: false, error: "failed" });
  });
});

describe("the function Chrome serialises into the page", () => {
  it("reports no_overlay when call 1's file is not in this document", () => {
    // It runs against whatever `document` is in scope, which in this environment is Node's
    // absence of one — so the honest unit assertion is the shape of the function, not its
    // behaviour in a page. The behaviour is the e2e's.
    expect(applyOverlayConfig.length).toBe(1);
    // It closes over nothing: every name in its source is a global of the target page or a
    // literal. If that stopped being true, `executeScript` would serialise a broken
    // function and the overlay would silently never mount.
    const source = applyOverlayConfig.toString();
    expect(source).toContain("fbOverlayConfig");
    expect(source).not.toMatch(/\bimport\b|\brequire\b/);
  });
});
