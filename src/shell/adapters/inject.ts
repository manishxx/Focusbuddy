/**
 * The one place that calls `chrome.scripting.executeScript` (OBSERVATION_SPEC §5,
 * SECURITY R7, API_CONTRACTS §4).
 *
 * Guards, in order:
 *  1. `await readyHardened` — `storage.local.setAccessLevel(TRUSTED_CONTEXTS)` does
 *     not survive a browser restart (ARCHITECTURE §13 V1), so an injection racing
 *     `harden()` could expose `storage.session`/`storage.local` to an untrusted
 *     context. Nothing is injected until hardening has resolved *successfully*.
 *  2. Target class — never an excluded, internal or incognito tab.
 *  3. `chrome.permissions.contains` for the tab's origin: a missing optional host
 *     permission returns `permission_missing` instead of throwing.
 *
 * Day 09 ships the adapter and its guard tests. The overlay content itself is Day 16 (D-058);
 * the AC-10 network test injects the real overlay bundle there.
 *
 * Nothing here records anything: no title, no URL, no origin reaches a diag code.
 */

/** Diagnostic codes (OBSERVATION_SPEC §7). Codes only — never a host or a message. */
export const DIAG_NO_PERMISSION = "E_INJECT_NO_PERMISSION";
export const DIAG_FAILED = "E_INJECT_FAILED";

export type InjectTarget = {
  tabId: number;
  /** `https://host/*`, built by the caller from the tab's URL. */
  origin: string;
  incognito: boolean;
  excluded: boolean;
  internal: boolean;
};

export type InjectError = "not_hardened" | "forbidden_target" | "permission_missing" | "failed" | "not_mounted";

export type InjectResult = { ok: true; documentId?: string } | { ok: false; error: InjectError };

/**
 * Call 2 of API_CONTRACTS §4: the config is **assigned** to the setter `overlay.js` defined
 * on `document` in the isolated world. This function is serialised by Chrome and evaluated
 * in the page, so it may close over nothing at all — every name in it is a global of the
 * target or a literal. `"no_overlay"` means call 1's file is not in this document, which is
 * what a navigation between the two calls looks like from here (T9).
 *
 * The property name is written as a literal on purpose: it is the one place the two halves
 * of the protocol have to agree, and a shared constant would not survive serialisation.
 */
export function applyOverlayConfig(config: unknown): "ok" | "no_overlay" {
  const doc: object = document;
  if (!("fbOverlayConfig" in doc)) return "no_overlay";
  doc.fbOverlayConfig = config;
  return "ok";
}

export type InjectDeps = {
  /** `readyHardened` from sw.ts: true only when the access level was applied. */
  readyHardened: Promise<boolean>;
  /** chrome.permissions.contains */
  contains: (origin: string) => Promise<boolean>;
  /** chrome.scripting.executeScript with files, isolated world, top frame. */
  executeFiles: (tabId: number, files: readonly string[]) => Promise<readonly { documentId?: string }[]>;
  /**
   * Call 2 (API_CONTRACTS §4.4): `func` + `args`, isolated world, targeted at the
   * `documentId` call 1 returned. Absent means the two-call injection is not available on
   * this build and `configure` answers `failed` rather than pretending.
   */
  executeConfig?: (tabId: number, documentId: string, config: unknown) => Promise<readonly { result?: unknown }[]>;
  diag?: (code: string) => void;
};

export interface Injector {
  inject(target: InjectTarget, files: readonly string[]): Promise<InjectResult>;
  /**
   * Call 2 of the overlay protocol: hands the overlay its `{nonce, interventionId, …}`.
   * The three guards run again — `permissions.contains` is checked per intervention and
   * never cached (OVERLAY_SPEC §3), and a permission revoked between the two calls must
   * stop the second one.
   */
  configure(
    target: InjectTarget,
    documentId: string,
    config: unknown,
  ): Promise<{ ok: true } | { ok: false; error: InjectError }>;
}

export function createInjector(deps: InjectDeps): Injector {
  const diag = deps.diag ?? ((): void => undefined);

  /** The three guards, in order (see the header). `null` means every one of them passed. */
  async function guards(target: InjectTarget, emptyPayload: boolean): Promise<InjectError | null> {
    // 1. R7: never before hardening has resolved successfully.
    let hardened = false;
    try {
      hardened = await deps.readyHardened;
    } catch {
      hardened = false;
    }
    if (!hardened) return "not_hardened";
    // 2. Never into a page we are not allowed to touch.
    if (target.incognito || target.excluded || target.internal) return "forbidden_target";
    if (emptyPayload || target.origin === "") return "forbidden_target";
    // 3. The optional host permission, checked rather than assumed.
    let allowed = false;
    try {
      allowed = await deps.contains(target.origin);
    } catch {
      allowed = false;
    }
    if (!allowed) {
      diag(DIAG_NO_PERMISSION);
      return "permission_missing";
    }
    return null;
  }

  return {
    async inject(target, files) {
      const refused = await guards(target, files.length === 0);
      if (refused !== null) return { ok: false, error: refused };
      try {
        const results = await deps.executeFiles(target.tabId, files);
        const documentId = results[0]?.documentId;
        return { ok: true, ...(documentId !== undefined && { documentId }) };
      } catch {
        // A Chrome error string can embed the URL, so only a code is recorded (T17).
        diag(DIAG_FAILED);
        return { ok: false, error: "failed" };
      }
    },

    async configure(target, documentId, config) {
      const refused = await guards(target, documentId === "");
      if (refused !== null) return { ok: false, error: refused };
      const run = deps.executeConfig;
      if (run === undefined) {
        diag(DIAG_FAILED);
        return { ok: false, error: "failed" };
      }
      try {
        const results = await run(target.tabId, documentId, config);
        // T9: the document the config landed in is the document call 1 returned, or there
        // is no overlay in it — a navigation in the window between the two calls.
        if (results[0]?.result !== "ok") {
          diag(DIAG_FAILED);
          return { ok: false, error: "not_mounted" };
        }
        return { ok: true };
      } catch {
        // Chrome rejects when the document is gone: the same race, seen from the other side.
        diag(DIAG_FAILED);
        return { ok: false, error: "not_mounted" };
      }
    },
  };
}

/** `https://host/*` for an http(s) page, "" for anything else. */
export function originPattern(url: string): string {
  const m = /^(https?):\/\/([^/?#]+)/i.exec(url.trim());
  if (m === null) return "";
  const scheme = (m[1] ?? "").toLowerCase();
  const authority = m[2] ?? "";
  const at = authority.lastIndexOf("@");
  const hostPort = at < 0 ? authority : authority.slice(at + 1);
  // Review M6: a match pattern has no port and its host is lowercase —
  // "https://example.com:8443/*" is an **invalid** pattern and
  // `permissions.contains` rejects the whole call. IPv6 literals keep their brackets,
  // so the port is whatever follows the last "]".
  const close = hostPort.lastIndexOf("]");
  const colon = hostPort.indexOf(":", close + 1);
  const host = (colon < 0 ? hostPort : hostPort.slice(0, colon)).toLowerCase();
  if (host === "") return "";
  return `${scheme}://${host}/*`;
}

/** The Chrome-backed dependencies. A factory, so importing this never touches `chrome`. */
export function chromeInjectDeps(readyHardened: Promise<boolean>, diag?: (code: string) => void): InjectDeps {
  return {
    readyHardened,
    contains: (origin) => chrome.permissions.contains({ origins: [origin] }),
    executeFiles: (tabId, files) =>
      chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        files: [...files],
        world: "ISOLATED",
      }),
    // API_CONTRACTS §4.4: `documentIds`, not `frameIds` — targeting the document call 1
    // returned is what makes a navigation between the two calls fail call 2 (T9).
    executeConfig: (tabId, documentId, config) =>
      chrome.scripting.executeScript({
        target: { tabId, documentIds: [documentId] },
        func: applyOverlayConfig,
        args: [config],
        world: "ISOLATED",
      }),
    ...(diag !== undefined && { diag }),
  };
}
