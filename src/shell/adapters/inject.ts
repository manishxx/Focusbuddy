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

export type InjectError = "not_hardened" | "forbidden_target" | "permission_missing" | "failed";

export type InjectResult = { ok: true; documentId?: string } | { ok: false; error: InjectError };

export type InjectDeps = {
  /** `readyHardened` from sw.ts: true only when the access level was applied. */
  readyHardened: Promise<boolean>;
  /** chrome.permissions.contains */
  contains: (origin: string) => Promise<boolean>;
  /** chrome.scripting.executeScript with files, isolated world, top frame. */
  executeFiles: (tabId: number, files: readonly string[]) => Promise<readonly { documentId?: string }[]>;
  diag?: (code: string) => void;
};

export interface Injector {
  inject(target: InjectTarget, files: readonly string[]): Promise<InjectResult>;
}

export function createInjector(deps: InjectDeps): Injector {
  const diag = deps.diag ?? ((): void => undefined);
  return {
    async inject(target, files) {
      // 1. R7: never before hardening has resolved successfully.
      let hardened = false;
      try {
        hardened = await deps.readyHardened;
      } catch {
        hardened = false;
      }
      if (!hardened) return { ok: false, error: "not_hardened" };
      // 2. Never into a page we are not allowed to touch.
      if (target.incognito || target.excluded || target.internal) return { ok: false, error: "forbidden_target" };
      if (files.length === 0 || target.origin === "") return { ok: false, error: "forbidden_target" };
      // 3. The optional host permission, checked rather than assumed.
      let allowed = false;
      try {
        allowed = await deps.contains(target.origin);
      } catch {
        allowed = false;
      }
      if (!allowed) {
        diag(DIAG_NO_PERMISSION);
        return { ok: false, error: "permission_missing" };
      }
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
    ...(diag !== undefined && { diag }),
  };
}
