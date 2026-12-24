/**
 * Resolution, coalescing, rate limiting and dedup (OBSERVATION_SPEC §2.3, FR-M7, T11).
 *
 * `resolve()` is the only path from a Chrome event to an observation:
 *
 *  1. Coalesce: every `resolve()` inside a 150 ms window collapses into one run,
 *     latest wins. A run in flight marks itself dirty and re-runs once at the end.
 *  2. `windows.getLastFocused()` — not focused → `FocusChanged(false)` and stop.
 *  3. `tabs.query({active: true, windowId})` — the single tab; none → stop. Window
 *     types "normal" and "app" only; "devtools" and "popup" are ignored.
 *  4. Per-tab rate limit: a title-only change less than 1,000 ms after the last
 *     observation for that tab is **deferred** to the end of the window, not dropped,
 *     so a flood collapses into one *final* observation. A URL change is never
 *     rate-limited.
 *  5. Build the `RawObservation` and hand it to the pure pipeline.
 *
 * The dedup memory (`Map<tabId, {key, at}>`, 200 entries, oldest evicted) holds the
 * title inside its key, so it lives **here, in memory only**, and dies with the SW
 * evaluation (D-028). It is cleared on `tabs.onRemoved`, `windows.onRemoved` and
 * session end.
 *
 * NOTE on the dedup rule: the spec's key is per tab, but dropping an event merely
 * because *that tab* last produced the same key loses a window switch back to an
 * unchanged tab (A → B → A), which AC-17 requires to be one segment per switch. The
 * drop therefore compares against the **last observation actually submitted** — the
 * current context — which still collapses a flood (AC-18) and still absorbs a
 * re-entrant event. The per-tab map remains, for the rate limit and for the
 * onRemoved/onWindowRemoved bookkeeping the spec asks for.
 *
 * Both memories are written only **after** the engine has accepted the observation
 * (`ok: true`), so a refused or failed submit leaves the context un-deduped and the
 * next event retries it (review M2); the failure itself is recorded as `E_OBS_SUBMIT`.
 */
import { dedupKey, observe } from "../../core/observation";
import type { ObserveContext, RawObservation } from "../../core/observation";
import type { SessionInput } from "../../core/session";
import { OBSERVED_WINDOW_TYPES, type TabsPort, type WindowsPort } from "../adapters/tabs";
import type { Gate } from "./gate";

export const COALESCE_MS = 150;
export const RATE_LIMIT_MS = 1_000;
export const DEDUP_MAX = 200;

/** Diagnostic codes (OBSERVATION_SPEC §7). Codes only — never a host or a title. */
export const DIAG_RESOLVE = "E_OBS_RESOLVE";
export const DIAG_MALFORMED = "E_OBS_MALFORMED_URL";
/** The engine refused or failed an observation — distinct from a rejected Chrome call. */
export const DIAG_SUBMIT = "E_OBS_SUBMIT";

export type Timer = { clear: () => void };

export type ResolverDeps = {
  gate: Gate;
  tabs: TabsPort;
  windows: WindowsPort;
  now: () => number;
  /** Preferences and our own origin, read per run (the gate is already `"on"`). */
  context: () => Promise<ObserveContext>;
  /** Hands the observation to the engine. `ok: false` is a failure (review M2). */
  submit: (input: SessionInput) => Promise<{ ok: boolean }>;
  /** Appends a diagnostic code; best effort. */
  diag: (code: string) => void;
  /** Injectable timer so tests need no real waiting. */
  schedule?: (run: () => void, ms: number) => Timer;
  coalesceMs?: number;
  rateLimitMs?: number;
};

export interface Resolver {
  /** Queue a resolution run (coalesced). */
  resolve(): void;
  /** The browser lost focus: nothing is observed until focus returns. */
  focusChanged(focused: boolean): void;
  /** `tabs.onRemoved`: drop this tab's dedup entry. */
  forgetTab(tabId: number): void;
  /** `windows.onRemoved`: drop the dedup entries for that window. */
  forgetWindow(windowId: number): void;
  /** Session end: the whole dedup memory goes. */
  clearAll(): void;
  /** Awaits any pending or in-flight run (tests, and the SW's own sequencing). */
  settled(): Promise<void>;
  /** Observed state, for tests. */
  stats(): { dedup: number; focused: boolean };
}

const defaultSchedule = (run: () => void, ms: number): Timer => {
  const id = setTimeout(run, ms);
  return { clear: () => clearTimeout(id) };
};

type Entry = { key: string; at: number; windowId: number; url: string };

export function createResolver(deps: ResolverDeps): Resolver {
  const schedule = deps.schedule ?? defaultSchedule;
  const coalesceMs = deps.coalesceMs ?? COALESCE_MS;
  const rateLimitMs = deps.rateLimitMs ?? RATE_LIMIT_MS;
  /** Insertion-ordered, so the first key is the oldest (Map keeps insertion order). */
  const seen = new Map<number, Entry>();
  let timer: Timer | null = null;
  let running: Promise<void> | null = null;
  let dirty = false;
  let focused = true;
  /** The key of the last submitted observation: the current context (see the header). */
  let currentKey: string | null = null;

  function remember(tabId: number, entry: Entry): void {
    seen.delete(tabId);
    seen.set(tabId, entry);
    while (seen.size > DEDUP_MAX) {
      const oldest = seen.keys().next();
      if (oldest.done === true) break;
      seen.delete(oldest.value);
    }
  }

  async function runOnce(): Promise<void> {
    // Step 2: only the focused window's active tab counts (AC-17).
    const win = await deps.windows.getLastFocused();
    if (win === null) return;
    if (!win.focused) {
      focused = false;
      return;
    }
    focused = true;
    if (win.type !== undefined && !OBSERVED_WINDOW_TYPES.includes(win.type)) return;

    // Step 3: the one active tab of that window.
    const tabs = await deps.tabs.queryActive(win.id);
    const tab = tabs.find((t) => t.active && t.id !== undefined) ?? tabs[0];
    if (tab === undefined || tab.id === undefined) return;
    const tabId = tab.id;
    const url = tab.url ?? "";
    const at = deps.now();

    const ctx = await deps.context();
    const result = observe(
      { tabId, windowId: win.id, url, title: tab.title ?? "", incognito: tab.incognito, at } satisfies RawObservation,
      ctx,
    );
    if (result.kind === "drop") {
      if (result.why === "malformed_url") deps.diag(DIAG_MALFORMED);
      return;
    }
    const key = dedupKey(result.obs);
    const previous = seen.get(tabId);
    // Step 8 (§3.1): the same context as the last observation means nothing changed —
    // drop it before the engine is touched (AC-18).
    if (key === currentKey) return;

    // Step 4: a title-only change inside the rate-limit window is deferred, never
    // dropped — a dropped last event would freeze a stale title in the UI.
    const titleOnly = previous !== undefined && previous.url === url;
    if (titleOnly && at - previous.at < rateLimitMs) {
      queue(rateLimitMs - (at - previous.at));
      return;
    }

    // Review M2: the context becomes "current" only once the engine has **accepted** it.
    // Marking it before the submit meant one transient storage failure deduped the retry
    // away for ever and the segment never opened at all.
    let reply: { ok: boolean };
    try {
      reply = await deps.submit({ kind: "observation", obs: result.obs });
    } catch {
      deps.diag(DIAG_SUBMIT);
      return;
    }
    if (!reply.ok) {
      deps.diag(DIAG_SUBMIT);
      return;
    }
    remember(tabId, { key, at, windowId: win.id, url });
    currentKey = key;
  }

  function start(): void {
    timer = null;
    if (running !== null) {
      dirty = true;
      return;
    }
    running = runOnce()
      .catch(() => {
        deps.diag(DIAG_RESOLVE);
      })
      .then(() => {
        running = null;
        if (dirty) {
          dirty = false;
          // Step 1: a run that went stale re-runs once, at the end.
          queue(0);
        }
      });
  }

  function queue(ms: number): void {
    if (timer !== null) return;
    timer = schedule(start, ms);
  }

  return {
    resolve() {
      if (deps.gate.isOff()) return;
      void deps.gate.isOn().then((on) => {
        if (on) queue(coalesceMs);
      });
    },
    focusChanged(next) {
      focused = next;
      if (!next && timer !== null) {
        timer.clear();
        timer = null;
      }
    },
    forgetTab(tabId) {
      seen.delete(tabId);
    },
    forgetWindow(windowId) {
      for (const [tabId, entry] of [...seen]) if (entry.windowId === windowId) seen.delete(tabId);
    },
    clearAll() {
      seen.clear();
      currentKey = null;
      if (timer !== null) {
        timer.clear();
        timer = null;
      }
    },
    async settled() {
      // Drain: a run can queue another run (dirty, or the deferred rate limit).
      for (let i = 0; i < 20; i++) {
        if (running !== null) await running;
        else if (timer !== null) {
          const t = timer;
          timer = null;
          t.clear();
          start();
        } else return;
      }
    },
    stats: () => ({ dedup: seen.size, focused }),
  };
}
