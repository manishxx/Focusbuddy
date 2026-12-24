// OBSERVATION_SPEC §5 and SECURITY R7: the injection adapter's guards.
// The point of R7: executeScript must not run before `readyHardened` resolves true,
// because the storage access level does not survive a browser restart.
import { describe, expect, it } from "vitest";
import { createInjector, originPattern, type InjectTarget } from "../../../src/shell/adapters/inject";

const target = (over: Partial<InjectTarget> = {}): InjectTarget => ({
  tabId: 5,
  origin: "https://docs.example.com/*",
  incognito: false,
  excluded: false,
  internal: false,
  ...over,
});

function rig(over: { hardened?: boolean | Promise<boolean>; allowed?: boolean; fail?: boolean } = {}) {
  const log: string[] = [];
  const diag: string[] = [];
  const injector = createInjector({
    readyHardened: over.hardened instanceof Promise ? over.hardened : Promise.resolve(over.hardened !== false),
    contains: (origin) => {
      log.push(`contains:${origin}`);
      return Promise.resolve(over.allowed !== false);
    },
    executeFiles: (tabId, files) => {
      log.push(`executeScript:${tabId}:${files.join(",")}`);
      if (over.fail === true) return Promise.reject(new Error("tab closed"));
      return Promise.resolve([{ documentId: "doc-1" }]);
    },
    diag: (code) => diag.push(code),
  });
  return { injector, log, diag };
}

describe("R7: nothing is injected before hardening has resolved", () => {
  it("no executeScript call at all while readyHardened is pending", async () => {
    let release: (v: boolean) => void = () => undefined;
    const pending = new Promise<boolean>((resolve) => {
      release = resolve;
    });
    const r = rig({ hardened: pending });
    const call = r.injector.inject(target(), ["overlay.js"]);
    await Promise.resolve();
    await Promise.resolve();
    expect(r.log).toEqual([]); // not even permissions.contains yet
    release(true);
    expect(await call).toEqual({ ok: true, documentId: "doc-1" });
    expect(r.log).toEqual(["contains:https://docs.example.com/*", "executeScript:5:overlay.js"]);
  });

  it("hardening that failed means no injection, ever", async () => {
    const r = rig({ hardened: false });
    expect(await r.injector.inject(target(), ["overlay.js"])).toEqual({ ok: false, error: "not_hardened" });
    expect(r.log).toEqual([]);
  });

  it("a rejected readyHardened is treated as not hardened", async () => {
    const r = rig({ hardened: Promise.reject(new Error("harden")) });
    expect(await r.injector.inject(target(), ["overlay.js"])).toEqual({ ok: false, error: "not_hardened" });
    expect(r.log).toEqual([]);
  });
});

describe("forbidden targets", () => {
  it.each([
    ["incognito", { incognito: true }],
    ["excluded", { excluded: true }],
    ["internal", { internal: true }],
  ])("never injects into a %s tab", async (_name, over) => {
    const r = rig();
    expect(await r.injector.inject(target(over), ["overlay.js"])).toEqual({ ok: false, error: "forbidden_target" });
    expect(r.log).toEqual([]);
  });

  it("no files and no origin are forbidden too", async () => {
    const r = rig();
    expect(await r.injector.inject(target(), [])).toEqual({ ok: false, error: "forbidden_target" });
    expect(await r.injector.inject(target({ origin: "" }), ["overlay.js"])).toEqual({
      ok: false,
      error: "forbidden_target",
    });
    expect(r.log).toEqual([]);
  });
});

describe("the optional host permission", () => {
  it("returns permission_missing instead of throwing, and records a code only", async () => {
    const r = rig({ allowed: false });
    expect(await r.injector.inject(target(), ["overlay.js"])).toEqual({ ok: false, error: "permission_missing" });
    expect(r.log).toEqual(["contains:https://docs.example.com/*"]);
    expect(r.diag).toEqual(["E_INJECT_NO_PERMISSION"]);
    expect(r.diag.join()).not.toContain("docs.example.com");
  });

  it("a rejecting permissions.contains is treated as missing", async () => {
    const log: string[] = [];
    const injector = createInjector({
      readyHardened: Promise.resolve(true),
      contains: () => Promise.reject(new Error("permissions")),
      executeFiles: () => {
        log.push("executeScript");
        return Promise.resolve([]);
      },
    });
    expect(await injector.inject(target(), ["overlay.js"])).toEqual({ ok: false, error: "permission_missing" });
    expect(log).toEqual([]);
  });
});

describe("a failing injection", () => {
  it("returns failed and records a code, never the Chrome message (T17)", async () => {
    const r = rig({ fail: true });
    expect(await r.injector.inject(target(), ["overlay.js"])).toEqual({ ok: false, error: "failed" });
    expect(r.diag).toEqual(["E_INJECT_FAILED"]);
    expect(r.diag.join()).not.toContain("tab closed");
  });

  it("an empty result is still ok, without a documentId", async () => {
    const injector = createInjector({
      readyHardened: Promise.resolve(true),
      contains: () => Promise.resolve(true),
      executeFiles: () => Promise.resolve([]),
    });
    expect(await injector.inject(target(), ["overlay.js"])).toEqual({ ok: true });
  });
});

describe("originPattern", () => {
  it("builds an http(s) origin pattern and nothing else", () => {
    expect(originPattern("https://docs.example.com/report?x=1")).toBe("https://docs.example.com/*");
    expect(originPattern("https://user@a.example/x")).toBe("https://a.example/*");
    for (const url of ["chrome://settings/", "about:blank", "file:///x", "data:text/html,x", "", "nonsense"]) {
      expect(originPattern(url), url).toBe("");
    }
  });

  // Review M6: "https://A.Example:8080/*" is not a valid match pattern — a pattern has
  // no port and a lowercase host — and `permissions.contains` rejects the WHOLE call,
  // so one such tab would have broken every injection check, not just its own.
  it("strips the port and lowercases the host (review M6)", () => {
    expect(originPattern("HTTP://A.Example:8080/x")).toBe("http://a.example/*");
    expect(originPattern("https://Docs.Example.COM/report")).toBe("https://docs.example.com/*");
    expect(originPattern("https://a.example:443/x")).toBe("https://a.example/*");
    expect(originPattern("https://user:pw@A.Example:8443/x")).toBe("https://a.example/*");
    // An IPv6 literal keeps its brackets; only the port after "]" goes.
    expect(originPattern("http://[::1]:3000/x")).toBe("http://[::1]/*");
    expect(originPattern("http://[::1]/x")).toBe("http://[::1]/*");
    expect(originPattern("https://a.example:/x")).toBe("https://a.example/*");
    expect(originPattern("https://:8080/x")).toBe("");
  });
});
