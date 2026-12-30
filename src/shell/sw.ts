/**
 * Service worker entry (ARCHITECTURE §2–§4). All listeners are registered
 * synchronously at the top level so Chrome can wake the worker for them.
 *
 * Start order on every evaluation: boot marker; hardening → openStorage (migrations,
 * raw purge, retention) → engine → Startup reconciliation, which is always the FIRST
 * input (src/shell/boot.ts). Alarms, idle changes and messages that arrive earlier
 * wait for the engine and queue behind Startup. If storage can't open, commands reply
 * storage_error and the next input retries initialisation.
 */
import { systemClock } from "../core/clock";
import { defaultPreferences } from "../core/storage/defaults";
import type { SessionInput } from "../core/session";
import { chromeEffectPorts, chromeSignals, setDetectionInterval } from "./adapters/chrome";
import { supportsPersistAcrossSessions } from "./adapters/chromeVersion";
import { chromeTabs, chromeWindowsPort } from "./adapters/tabs";
import { createBoot, writeBootMarker } from "./boot";
import { runDeleteAll } from "./engine/deleteAllFlow";
import { createEngine, type EngineReply } from "./engine/engine";
import type { DeletePorts } from "./engine/ports";
import { kvSnapshotPort } from "./engine/snapshotPort";
import { harden, isHardened, type HardeningApi } from "./hardening";
import { createRouter, type Reply } from "./messaging/router";
import { createAttention } from "./observation/attention";
import { createContextCache, withPrefsInvalidation } from "./observation/context";
import { createGate } from "./observation/gate";
import { createHandlers } from "./observation/listeners";
import { createResolver } from "./observation/resolver";
import { chromeLocalArea, chromeSessionArea } from "./storage/kv";
import { diagRepo } from "./storage/kvRepos";
import { openStorage, type OpenStorageResult } from "./storage/openStorage";

// Explicit wrappers: chrome APIs are only ever called directly (lint rule fb/chrome-access).
const api: HardeningApi = {
  storage: {
    local: { setAccessLevel: (options) => chrome.storage.local.setAccessLevel(options) },
    session: { set: (items) => chrome.storage.session.set(items) },
  },
  sidePanel: { setPanelBehavior: (behavior) => chrome.sidePanel.setPanelBehavior(behavior) },
};

// Runs on every evaluation of the worker: first install, browser start, and every
// wake-up after the worker was stopped (the access level is not persisted).
const ready: Promise<string[]> = harden(api, "evaluate");

/**
 * Resolves true only when storage.local is restricted to trusted contexts for this
 * worker evaluation. RULE: every future injection into a web page (the Strict overlay
 * via chrome.scripting.executeScript) must go through ONE adapter that awaits
 * `readyHardened` and refuses to inject when it is false; otherwise a content script
 * could read chrome.storage.local before the access level is applied. That adapter
 * arrives on Day 09 (ARCHITECTURE §3 shell/adapters/overlay). Registered content
 * scripts are banned by lint for the same reason.
 */
export const readyHardened: Promise<boolean> = ready.then(isHardened);

const recordDiag = (code: string): void => {
  void diagRepo(chromeLocalArea(), () => systemClock.now())
    .append(code)
    .catch(() => undefined);
};

// Review F2: a per-evaluation boot marker (no user data).
void writeBootMarker(chromeSessionArea(), systemClock.now()).catch(() => undefined);

// Review F11/N3: an unhandled rejection is a bug. Record a diag code (no message text,
// which could carry a URL) and let it surface in chrome://extensions → Errors as well.
addEventListener("unhandledrejection", () => {
  void diagRepo(chromeLocalArea(), () => systemClock.now())
    .append("E_UNHANDLED_REJECTION")
    .catch(() => undefined);
});

/**
 * The observation gate (OBSERVATION_SPEC §2.2). `"unknown"` until one existence read
 * of `session.active`, which goes through the engine so it shares the queue and the
 * delete epoch; the engine's `onState` hook keeps it in step afterwards.
 */
const gate = createGate({
  readSession: async () => {
    const engine = await boot.engine();
    const read = await engine.run((repos) => repos.active.get());
    if (!("state" in read)) return { recording: false, present: false };
    const state = read.state.session.state;
    // M3: observation needs ACTIVE; attention needs only that a session exists.
    return { recording: state === "ACTIVE", present: state !== "ENDING" };
  },
});

/** Set by makeEngine, so the delete-all flow can reach the opened storage. */
let opened: OpenStorageResult | null = null;

/** Whether the last state the engine published was ACTIVE (for the M5 resolve-on-start). */
let wasActive = false;

const boot = createBoot({
  init: async () => {
    await readyHardened;
    const opened = await openStorage({
      local: chromeLocalArea(),
      session: chromeSessionArea(),
      idbFactory: indexedDB,
      now: () => systemClock.now(),
    });
    try {
      // FR-M3 / V5: re-applied on every SW evaluation (it isn't observable, so it is
      // simply re-set), clamped to Chrome's 15 s minimum.
      setDetectionInterval((await opened.repos.prefs.get()).prefs.idleThresholdSec);
    } catch {
      setDetectionInterval(defaultPreferences().idleThresholdSec);
    }
    return opened;
  },
  makeEngine: (result) => {
    opened = result;
    return createEngine({
      repos: withPrefsInvalidation(result.repos, () => observeCache.invalidate()),
      ports: effectPorts,
      signals: chromeSignals,
      // ADR-0008: the recovery title gate shares this cache with the resolver, so there
      // is one observation context and one exclusion rule in the extension.
      observeContext: () => observeCache.get(),
      clock: systemClock,
      newId: () => crypto.randomUUID(),
      notices: result.notices,
      safeMode: result.mode === "safe",
      onState: (state) => {
        const active = state !== null && state.session.state === "ACTIVE";
        const present = state !== null && state.session.state !== "ENDING";
        gate.set({ recording: active, present });
        if (!active) {
          resolver.clearAll();
          // The tracker keeps its memory while the session is merely paused: the raw
          // signals stay current (M3), and only the end of the session forgets them.
          if (!present) attention.reset();
          wasActive = false;
          return;
        }
        // Review M5: the product's central flow is "start a task and stay on the page
        // you are already reading". Without this, that flow fires no Chrome event and
        // produces no segment at all. The dedup and extend rules absorb a redundant run.
        if (!wasActive) resolver.resolve();
        wasActive = true;
      },
    });
  },
  snapshot: kvSnapshotPort(chromeSessionArea()),
  recordDiag: (code) => diagRepo(chromeLocalArea(), () => systemClock.now()).append(code),
  now: () => systemClock.now(),
});

const effectPorts = chromeEffectPorts({
  persistAcrossSessions: supportsPersistAcrossSessions(navigator.userAgent),
});

/**
 * The observe context (OBSERVATION_SPEC §3): preferences and our own origin, cached so
 * a burst of observations is not a burst of storage reads. Every preferences write
 * invalidates it (m7), through `withPrefsInvalidation` above.
 */
const observeCache = createContextCache({
  now: () => systemClock.now(),
  ownExtensionOrigin: () => chrome.runtime.getURL("").replace(/\/$/, ""),
  readPrefs: async () => {
    // D-062: deliberately NOT through `engine.run`. Effects are executed inside the
    // engine's serial queue, and the `ShowRecovery` effect calls `observeContext()` for
    // the title gate (ADR-0008); a queued read from there waits on the very job that is
    // calling it, and the queue is then stuck for the life of the worker — every later
    // command from the panel goes unanswered. `prefs.get` is one storage read with no
    // reducer and no cross-key invariant, so it needs no serialisation, and any write
    // through the engine's repositories invalidates this cache anyway (m7).
    await boot.engine();
    const repos = opened?.repos;
    if (repos === undefined) throw new Error("storage_unavailable");
    return (await repos.prefs.get()).prefs;
  },
});

const resolver = createResolver({
  gate,
  tabs: chromeTabs,
  windows: chromeWindowsPort(),
  now: () => systemClock.now(),
  context: () => observeCache.get(),
  submit: (input) => submit(input),
  diag: recordDiag,
});

/** The 2 s unfocus debounce (ATTENTION_SPEC §3.1); a regain is immediate. */
const attention = createAttention({
  submit: (input) => submit(input),
  now: () => systemClock.now(),
  diag: recordDiag,
});

const handlers = createHandlers({ gate, resolver, attention, windowIdNone: chrome.windows.WINDOW_ID_NONE });

// Start initialising now; failures are retried by the next input.
void boot.engine().catch(() => undefined);

function submit(input: SessionInput): Promise<EngineReply> {
  return boot.engine().then(
    (engine) => engine.enqueue(input),
    (): EngineReply => ({ ok: false, error: "storage_error" }),
  );
}

const deletePorts: DeletePorts = {
  contextMenus: {
    removeAll: () => chrome.contextMenus.removeAll(),
  },
  teardown: {
    // No overlay is injected yet (Day 16 since D-058 moved it), so there is nothing to remove.
    removeOverlays: () => Promise.resolve(),
    closeOffscreen: async () => {
      try {
        await chrome.offscreen.closeDocument();
      } catch {
        // No offscreen document open: nothing to close.
      }
    },
  },
  permissions: {
    // The optional host patterns come from the manifest, so no remote URL literal
    // appears in the bundle (the build verifier rejects those) and the two can never
    // drift apart.
    hasHostPermission: async () => {
      const declared: unknown = chrome.runtime.getManifest().optional_host_permissions;
      const origins = Array.isArray(declared) ? declared.filter((o): o is string => typeof o === "string") : [];
      if (origins.length === 0) return false;
      return chrome.permissions.contains({ origins });
    },
  },
};

const router = createRouter({
  runtimeId: chrome.runtime.id,
  getURL: (path) => chrome.runtime.getURL(path),
  engine: () => boot.engine(),
  now: () => systemClock.now(),
  // Local time for "until 5pm": read here, never in the pure core (PARSER_SPEC §2).
  tzOffsetMin: () => -new Date().getTimezoneOffset(),
  deleteAll: async (options) => {
    const engine = await boot.engine();
    const store = opened;
    const result = await runDeleteAll(
      {
        engine,
        ports: effectPorts,
        deletePorts,
        local: chromeLocalArea(),
        session: chromeSessionArea(),
        idbFactory: indexedDB,
        closeFns: store === null ? [] : [store.close],
        now: () => systemClock.now(),
        // Step 1, inside the queue (review M4): nothing may be observed from here on
        // until a new session starts.
        closeObservation: () => {
          gate.set({ recording: false, present: false });
          wasActive = false;
          resolver.clearAll();
          attention.reset();
          observeCache.invalidate();
        },
      },
      options,
    );
    return result;
  },
});

chrome.runtime.onInstalled.addListener(() => {
  // Opens nothing on install yet (onboarding arrives later). Re-applying is
  // idempotent and covers an install that races the top-level call.
  void ready.then(() => harden(api, "installed"));
});

chrome.runtime.onStartup.addListener(() => {
  void ready.then(() => harden(api, "startup"));
});

chrome.alarms.onAlarm.addListener((alarm) => {
  void submit({ kind: "alarm", name: alarm.name });
});

chrome.idle.onStateChanged.addListener((state) => {
  void submit({ kind: "idle", state, at: systemClock.now() });
});

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse: (reply: Reply) => void) => {
  void router.handle(message, sender).then(sendResponse, () => sendResponse({ id: "", ok: false, error: "internal" }));
  return true; // reply asynchronously
});

// ---- observation listeners (OBSERVATION_SPEC §2.1, FR-M1) ----
// Registered synchronously at the top level so Chrome can wake the worker for them.
// Each handler returns before touching any other Chrome API when the gate is "off"
// (AC-20). No polling, no setInterval, no alarm belongs to this pipeline.

chrome.tabs.onActivated.addListener((info) => {
  handlers.onActivated({ tabId: info.tabId, windowId: info.windowId });
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  handlers.onUpdated(tabId, { ...changeInfo });
});

chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  handlers.onReplaced(addedTabId, removedTabId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  handlers.onRemoved(tabId);
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  handlers.onFocusChanged(windowId);
});

chrome.windows.onRemoved.addListener((windowId) => {
  handlers.onWindowRemoved(windowId);
});
