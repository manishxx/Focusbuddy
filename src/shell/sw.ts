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
import { observe } from "../core/observation";
import type { Observation } from "../core/observation/types";
import { decideAlert, type DeliverableChannels } from "../core/policy";
import { defaultPreferences } from "../core/storage/defaults";
import type { SessionInput } from "../core/session";
import type { DeliveryChannel, Preferences } from "../core/types";
import { chromeEffectPorts, chromeSignals, setDetectionInterval } from "./adapters/chrome";
import { supportsPersistAcrossSessions } from "./adapters/chromeVersion";
import { chromeInjectDeps, createInjector, originPattern } from "./adapters/inject";
import {
  createOverlayAdapter,
  createOverlayResponseHandler,
  overlayChannelAvailable,
  overlayLabels,
} from "./adapters/overlay";
import { createOverlayLifecycle, OVERLAY_TTL_ALARM } from "./adapters/overlayLifecycle";
import { createOffscreenAudio, soundChannelAvailable, supportsOffscreen } from "./adapters/sound";
import { chromeTabFocus, chromeTabs, chromeWindowsPort } from "./adapters/tabs";
import { createBoot, writeBootMarker } from "./boot";
import { runDeleteAll } from "./engine/deleteAllFlow";
import { createEngine, type EngineReply } from "./engine/engine";
import type { DeletePorts, EffectPorts } from "./engine/ports";
import { kvSnapshotPort } from "./engine/snapshotPort";
import { harden, isHardened, type HardeningApi } from "./hardening";
import { responseForButton } from "./engine/alerts";
import { createResponder } from "./messaging/respond";
import { createRouter, type Reply } from "./messaging/router";
import { MUTE_AND_PAUSE, runMuteAndPause } from "./messaging/shortcut";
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
      // ALERT_SPEC §2. The ceiling is left at the default, `DELIVERABLE_LEVEL_TODAY`;
      // what this build can actually perform is the *set* below, not an integer, and as of
      // Day 17 the set can reach every rung: `notification`, `sound` and `overlay`.
      decideAlert,
      // ADR-0009: the set, computed per decision, not an integer ceiling.
      deliverableChannels,
      // D-105: and which of the absent ones are merely not yet determined, so the ladder
      // notice does not report "not yet asked" as "not deliverable".
      undeterminedChannels,
      notices: result.notices,
      safeMode: result.mode === "safe",
      onState: (state) => {
        // OVERLAY_SPEC §2, D-093: **removal only.** Showing the overlay is a delivery and
        // belongs to the effect runner (`ShowOverlay`); taking one down is reconciliation —
        // "the state says there should be no overlay, so there must be none" — which is
        // what a state observer is for, and which has to hold on paths the reducer never
        // reaches, a worker waking into a settled intervention included. Never awaited:
        // `onState` must not fail an input.
        void overlayLife.removeStale(state).catch(() => undefined);
        const active = state !== null && state.session.state === "ACTIVE";
        const present = state !== null && state.session.state !== "ENDING";
        gate.set({ recording: active, present });
        if (!active) {
          resolver.clearAll();
          // The tracker keeps its memory while the session is merely paused: the raw
          // signals stay current (M3), and only the end of the session forgets them.
          if (!present) {
            attention.reset();
            // B-024 / D-110: and so does the last observation. It had exactly one writer and
            // no reader ever cleared it, so `undeterminedChannels()`'s premise — "at
            // `session.start` there is no observation and there cannot be one" — held only
            // for the first session of a worker's life. Every session after it computed the
            // overlay's availability from a page the previous session was looking at, which
            // decided whether that user was warned about their ladder at all. Cleared at the
            // end of the session, not on a pause: a paused session resumes on the same page.
            lastObservation = null;
          }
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

/**
 * FEASIBILITY item 10 / known gap 4: `createDocument` behind a single in-flight promise,
 * so two concurrent level-2 deliveries make **one** call. The reason is
 * `AUDIO_PLAYBACK` and there is no other (AUDIO_SPEC §5) — `fb/chrome-call-args` refuses
 * any other reason and any non-literal argument, so that limit is checked and not just
 * written down.
 *
 * `url` is `chrome.runtime.getURL`, which is both what Chrome wants and what keeps a URL
 * literal out of the bundle: the build verifier rejects those.
 */
const soundAdapter = createOffscreenAudio({
  createDocument: () =>
    chrome.offscreen.createDocument({
      url: chrome.runtime.getURL("offscreen.html"),
      reasons: ["AUDIO_PLAYBACK"],
      justification: "Plays the check-in sound for a level-2 reminder (FR-I9).",
    }),
  // The document is the only context that reads this message; the side panel and the
  // options page are forbidden `onMessage` by lint (API_CONTRACTS §1), and the worker does
  // not receive its own `sendMessage`.
  send: (message: unknown) => chrome.runtime.sendMessage(message),
  prefs: () => currentPrefs().then((p) => p.sound),
});

const effectPorts: EffectPorts = {
  ...chromeEffectPorts({
    persistAcrossSessions: supportsPersistAcrossSessions(navigator.userAgent),
  }),
  /**
   * D-093: the Strict overlay, driven by the **effect runner**. It used to hang off
   * `onState`, which meant the overlay was shown after `confirm` had already written the
   * `InterventionRecord`, so `deliveredVia` could never honestly carry `"overlay"`. As a
   * port it returns its outcome, the runner folds that into the one `confirm`, and the
   * record states a fact again (D-088).
   *
   * Everything this needs that core cannot hold — the target class, the preferences and
   * every string — is resolved here. A refusal is a *result*: nothing below throws for a
   * reason the adapter can name.
   */
  overlay: {
    async show({ interventionId, tabId, taskLabel }) {
      const target = await overlayTarget(tabId);
      // The tab has gone or cannot be observed, so there is no page to host an overlay.
      if (target === null) return { ok: false, refusal: "unavailable_page" };
      const prefs = await currentPrefs().catch(() => null);
      if (prefs === null) return { ok: false, refusal: "failed" };
      const shown = await overlayAdapter.show({
        interventionId,
        target: { tabId, ...target },
        countdownSec: prefs.overlay.countdownSec,
        labels: overlayLabels(prefs, taskLabel),
      });
      // D-092: the nonce dies at `expiresAt`, and an overlay whose buttons are refused
      // without saying so is T13. The alarm is armed only for an overlay that really went
      // up, and from the record's own instant rather than a second copy of the TTL.
      if (shown.ok) await overlayLife.armTtl(interventionId);
      else overlayLife.forget();
      return shown.ok ? { ok: true } : { ok: false, refusal: shown.refusal };
    },
  },
  /**
   * AUDIO_SPEC §4: the level-2 sound, driven by the **effect runner** for the same reason
   * the overlay is — its outcome has to reach `deliveredVia`, and only the delivery knows
   * what that outcome was (D-088, D-093).
   *
   * Everything core cannot hold is resolved below: the tone and the volume come from
   * preferences read at the moment of delivery, and the offscreen document is created
   * behind the in-flight guard. A refusal is a *result*; nothing here throws for a reason
   * the adapter can name.
   */
  sound: soundAdapter,
};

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
  // The tab the drift is about, for the overlay's channel availability (ADR-0009).
  if (input.kind === "observation") {
    lastObservation = input.obs;
    const host = input.obs.host ?? "";
    // The permission answer follows the host, so a new host gets a fresh one. Drift to
    // level 3 takes minutes of observations, so by the time a level-3 decision is made the
    // answer for that host has long since arrived.
    if (host !== "" && hostGrant?.host !== host) void refreshHostGrant(host).catch(() => undefined);
  }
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
    // DATA_MODEL §6 step 3: an overlay still on a page after "Delete all data" would be a
    // control answering for a session that no longer exists.
    removeOverlays: async () => {
      await overlayAdapter.remove();
    },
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

/**
 * `intervention.respond` for the notification's own buttons. They do not go through the
 * message router — a Chrome listener has no envelope and no sender — so they share the
 * responder instead, which is where the contract actually lives.
 */
const responder = createResponder({
  engine: () => boot.engine().catch(() => null),
  focusTab: (tabId) => chromeTabFocus.focus(tabId),
  // D-104 / ADR-0011: an intervention answered anywhere takes its overlay down. It removes
  // only when the overlay is up for this very intervention, and it records nothing: the
  // answer that triggered it is already on the record.
  //
  // **This responder serves the notification buttons only.** The sentence that used to stand
  // here — that every surface's response goes through this one responder — was false, and
  // D-112 is what it cost: `createResponder` is one implementation *instantiated twice*, and
  // the router (the panel, the intervention page) builds its own, which had no hook. The
  // identical line is now passed to `createRouter` below. Anything with behaviour added here
  // has to go there too.
  onAnswered: (interventionId) => overlayLife.answered(interventionId),
  now: () => systemClock.now(),
});

// ---------------------------------------------------------------------------
// The Strict overlay (OVERLAY_SPEC v1.0, API_CONTRACTS §4, FR-I6)
// ---------------------------------------------------------------------------

/**
 * The facts OVERLAY_SPEC §2 asks about, kept current rather than read inside the decision.
 *
 * `deliverableChannels()` is called **synchronously** by the engine, once per decision
 * (ADR-0009), and three of the four facts — the preference, the host permission and
 * hardening — are answered by asynchronous APIs. So each is refreshed on every event that
 * can change it and read synchronously here.
 *
 * **The permission answer is per host, not per build.** Chrome's own site-access UI can
 * narrow a granted wildcard to particular sites, so "do we hold every pattern the manifest
 * declares" is the wrong question: it says no for a user who granted exactly the site they
 * are on. What is held is `{host, allowed}` for the host of the last observation — which is
 * the tab the drift is about — refreshed whenever the observed host changes and whenever a
 * permission is added or removed. A host with no answer yet is a **no**.
 *
 * The invalidation story, stated plainly because it is a cache:
 *  - a stale **no** costs one check-in its overlay, and corrects itself on the next
 *    observation of that host, which arrives within seconds;
 *  - a stale **yes** costs nothing at all, because `inject.ts` runs the authoritative
 *    `permissions.contains` for that exact origin at injection time and returns
 *    `permission_missing` rather than injecting. The decision can be optimistic; the
 *    injection cannot, and only the injection touches the page.
 *
 * That asymmetry is the whole reason this is safe to do synchronously. If the guard in
 * `inject.ts` were not there, it would not be.
 */
let hostGrant: { host: string; allowed: boolean } | null = null;
let overlayPrefs: Preferences["overlay"] = defaultPreferences().overlay;
/**
 * AUDIO_SPEC §4: the sound's availability is knowable **without a page** — the preference,
 * and whether the offscreen API is there — which is exactly why sound is never
 * "undetermined" in B-022's sense and `undeterminedChannels()` gains nothing from this day.
 * Kept current here for the same reason `overlayPrefs` is: `deliverableChannels()` is
 * called synchronously and `prefs.get` is not.
 */
let soundPrefs: Preferences["sound"] = defaultPreferences().sound;
/** Constant for the life of the worker: the browser does not change version under us. */
const offscreenSupported = supportsOffscreen(navigator.userAgent);
let hardenedNow = false;
let lastObservation: Observation | null = null;

void readyHardened.then(
  (ok) => {
    hardenedNow = ok;
  },
  () => undefined,
);

/**
 * Preferences, read directly and **not** through `engine.run` — the same D-062 reason the
 * observe context gives: effects run inside the engine's serial queue, and a read queued
 * from one would wait on the job calling it.
 */
async function currentPrefs(): Promise<Preferences> {
  await boot.engine();
  const repos = opened?.repos;
  if (repos === undefined) throw new Error("storage_unavailable");
  return (await repos.prefs.get()).prefs;
}

/**
 * A match pattern, assembled rather than written: a literal `https://…` anywhere in the
 * bundle fails the build verifier's remote-URL check, and assembling it is also how
 * `originPattern` avoids the same trap.
 */
const HOST_SCHEMES: readonly string[] = ["https", "http"];
const hostPattern = (scheme: string, host: string): string => `${scheme}://${host}/*`;

/** Per-host, per-intervention, and never assumed (OVERLAY_SPEC §3). */
async function refreshHostGrant(host: string): Promise<void> {
  if (host === "") {
    hostGrant = null;
    return;
  }
  let allowed = false;
  for (const scheme of HOST_SCHEMES) {
    const held = await chrome.permissions.contains({ origins: [hostPattern(scheme, host)] }).catch(() => false);
    if (held) {
      allowed = true;
      break;
    }
  }
  hostGrant = { host, allowed };
}

/**
 * Re-reads the preference-backed channel facts. Named for the overlay because that is what
 * it was written for; `prefs.sound` is read here too, because the one event that can change
 * either — a write to preferences — is the same event (see `storage.local.onChanged` below).
 */
async function refreshOverlayFacts(): Promise<void> {
  const prefs = await currentPrefs().catch(() => defaultPreferences());
  overlayPrefs = prefs.overlay;
  soundPrefs = prefs.sound;
  await refreshHostGrant(lastObservation?.host ?? "");
}

/** ADR-0009: level 0's channels are unconditional; level 1's notification is this build's. */
const BASE_CHANNELS: readonly DeliveryChannel[] = ["badge", "panel", "notification"];

/**
 * The deliverable channel set for the intervention being decided right now (ADR-0009).
 * `sound` is in the set when the preference is on and the offscreen API is there
 * (AUDIO_SPEC §4); `overlay` is in it exactly when all four of OVERLAY_SPEC §2's conditions
 * hold.
 *
 * **Day 17 closes the hole at rung 2.** `"sound"` had been absent from every shipped set
 * since Day 03, which is the single fact behind B-015/D-098, B-022/D-105 and D-109: with
 * nothing able to deliver rung 2, Strict's ladder had a *hole* rather than a cap, the
 * session-start notice fired for every Strict session, and `overlay_disabled` was
 * unreachable so D-096 was inert the day it was ruled. With the sound real and the overlay
 * on, nothing is missing, no ladder notice is raised at session start, and
 * `overlay_disabled` becomes reachable by design.
 */
function deliverableChannels(): DeliverableChannels {
  const channels = new Set<DeliveryChannel>(BASE_CHANNELS);
  if (soundChannelAvailable({ enabled: soundPrefs.enabled, offscreenSupported })) channels.add("sound");
  const obs = lastObservation;
  const host = obs?.host ?? "";
  const grant = hostGrant;
  if (
    obs !== null &&
    overlayChannelAvailable({
      enabled: overlayPrefs.enabled,
      hostPermission: grant !== null && grant.host === host && grant.allowed,
      hardened: hardenedNow,
      target: {
        origin: host,
        incognito: obs.flags.ephemeral,
        excluded: obs.flags.excluded,
        internal: obs.flags.internal,
      },
    })
  ) {
    channels.add("overlay");
  }
  return channels;
}

/**
 * D-105 (B-022): the channels whose availability this shell has **not been able to ask
 * about yet**,
 * as against the ones it has asked about and got a no.
 *
 * There is exactly one today, and one reason for it. Every per-page fact the overlay needs
 * — the host permission, the exclusion class, whether a content script can run there at all
 * — is a fact about the observed page, and `lastObservation` is set only by the observation
 * pipeline, which is gated on an ACTIVE session.
 *
 * **The premise this rested on, and the correction (B-024 / D-110).** This comment used to
 * say that at `session.start` there is no observation "and there cannot be one". That was
 * true of the *first* session of a service-worker lifetime and false of every one after it:
 * `lastObservation` had one writer and no reader ever cleared it, so a second session in a
 * live worker computed the overlay's availability from the page the previous session was
 * looking at — and because the session-start gate then asked about the **top rung only**, a
 * stale "yes" silenced the notice altogether while a stale "no" recorded a gap on no fresh
 * evidence. It is cleared at the end of a session now (see `onState`), which is what makes
 * the sentence above true rather than nearly true. (The gate asks about every rung since
 * D-117; the stale-observation fault it describes was the same either way.)
 *
 * An undetermined channel is still not delivered — a delivery needs a page — so no decision
 * and no clamp changes. What it is subtracted from is what the user is **told** is missing,
 * which since D-117 is also the gate on whether they are told anything at all: the two read
 * one fact, so an overlay nobody has asked about cannot become a rung the user is informed
 * they gave up.
 *
 * The preference is the one thing that is knowable without a page, so it is the one thing
 * checked here: `enabled` false is a real no, not an unknown. Hardening and the host grant
 * are deliberately **not** treated as undetermined — `hardenedNow` false may also mean
 * "not resolved yet", and a narrow rule that is exactly true beats a wider one that guesses.
 */
function undeterminedChannels(): DeliverableChannels {
  const unknown = new Set<DeliveryChannel>();
  if (overlayPrefs.enabled && lastObservation === null) unknown.add("overlay");
  return unknown;
}

const injector = createInjector(chromeInjectDeps(readyHardened, recordDiag));

const overlayAdapter = createOverlayAdapter({
  injector,
  // API_CONTRACTS §4.3: `storage.session`, which content scripts cannot read, never
  // `storage.local`, whose access level does not survive a browser restart (V1).
  session: chromeSessionArea(),
  now: () => systemClock.now(),
  newNonce: () => crypto.randomUUID(),
  diag: recordDiag,
});

const overlayResponses = createOverlayResponseHandler({
  respond: (payload) => responder.respond(payload),
  engine: () => boot.engine().catch(() => null),
  now: () => systemClock.now(),
});

/**
 * The overlay's lifetime (D-092, D-093): the TTL, the state-driven removal, and the single
 * piece of memory both need. Extracted from this file so it can be driven by a test —
 * `sw.ts` registers listeners on import and cannot be loaded under vitest, and a timer that
 * writes `dismissed` into someone's record is not a thing to ship without a control.
 */
const overlayLife = createOverlayLifecycle({
  alarms: effectPorts.alarms,
  overlay: overlayAdapter,
  now: () => systemClock.now(),
  dismiss: (interventionId) => overlayResponses.dismiss(interventionId),
  // M2: an alarm Chrome refused leaves the overlay with no TTL, which is the case the TTL
  // exists to close. It stays best effort, and it stops being silent.
  diag: recordDiag,
});

/**
 * The target class for one tab, decided the way every other page is decided: the raw url
 * and title go through the same pure `observe()` the live pipeline uses (ADR-0008), so the
 * exclusion rule is the same rule. `null` means the tab has gone or cannot be observed.
 */
async function overlayTarget(
  tabId: number,
): Promise<{ origin: string; incognito: boolean; excluded: boolean; internal: boolean } | null> {
  // The same single-tab read the recovery title gate uses (ADR-0008): one read, used once
  // and dropped, nothing persisted.
  const tab = await (effectPorts.tabs?.read(tabId) ?? Promise.resolve(null)).catch(() => null);
  if (tab === null) return null;
  const ctx = await observeCache.get();
  const result = observe(
    {
      tabId,
      windowId: tab.windowId ?? -1,
      url: tab.url ?? "",
      title: tab.title ?? "",
      incognito: tab.incognito === true,
      at: systemClock.now(),
    },
    ctx,
  );
  const flags = result.kind === "observation" ? result.obs.flags : null;
  return {
    origin: originPattern(tab.url ?? ""),
    incognito: tab.incognito === true,
    // A dropped observation is a page the pipeline will not look at, so the overlay does
    // not go on it either; `internal` is the honest class for "not a page we observe".
    excluded: flags?.excluded ?? false,
    internal: flags === null ? true : flags.internal,
  };
}

/**
 * D-092 / D-093: the TTL self-dismissal and the state-driven removal now live in
 * `adapters/overlayLifecycle.ts`, with their reasoning, so that they can be tested. The
 * one thing that stayed here is the decision to put the timer in the **worker** at all:
 * a self-dismissal has to report an outcome, and the only thing a content script could
 * report it with is the nonce, which at that instant is precisely what has expired; the
 * two-minute wait is also exactly the window in which an idle worker is killed and a page
 * timer is lost to a navigation or a bfcache suspend, while an alarm survives both.
 */

/**
 * The tab the overlay is on navigated or closed, so the intervention is `dismissed`
 * (API_CONTRACTS §4.8). The overlay has already gone with the document; what is left is to
 * forget the nonce and record the outcome, which is why this does not try to close anything.
 */
async function overlayTabGone(tabId: number): Promise<void> {
  const pending = await overlayAdapter.pending();
  if (pending === null || pending.tabId !== tabId) return;
  overlayLife.forget();
  const taken = await overlayAdapter.remove();
  if (taken !== null) await overlayResponses.dismiss(taken.interventionId);
}

void refreshOverlayFacts().catch(() => undefined);

chrome.permissions.onAdded.addListener(() => {
  void refreshOverlayFacts().catch(() => undefined);
});

// A write to preferences can turn the overlay on or off, so the facts are re-read rather
// than left to go stale until the next permission event.

/**
 * OVERLAY_SPEC §3: the permission can be revoked in Chrome's own UI at any time, and the
 * options page must not keep showing a toggle that no longer does anything. The preference
 * and the permission are two facts, so the one the product can no longer act on is cleared.
 */
chrome.permissions.onRemoved.addListener(() => {
  void (async () => {
    await refreshOverlayFacts().catch(() => undefined);
    if ((hostGrant?.allowed ?? false) || !overlayPrefs.enabled) return;
    const engine = await boot.engine().catch(() => null);
    if (engine === null) return;
    await engine
      .run((repos) => repos.prefs.update({ overlay: { ...overlayPrefs, enabled: false } }))
      .catch(() => undefined);
    await refreshOverlayFacts().catch(() => undefined);
  })();
});

chrome.storage.local.onChanged.addListener((changes) => {
  if (!Object.hasOwn(changes, "prefs")) return;
  void refreshOverlayFacts().catch(() => undefined);
});

const router = createRouter({
  runtimeId: chrome.runtime.id,
  getURL: (path) => chrome.runtime.getURL(path),
  engine: () => boot.engine(),
  now: () => systemClock.now(),
  focusTab: (tabId) => chromeTabFocus.focus(tabId),
  // D-112: the router builds its **own** responder, so the D-104 hook has to be given to it
  // too. Measured in a browser: an intervention answered in the side panel left its overlay
  // standing, asking a question the user had already answered.
  onAnswered: (interventionId) => overlayLife.answered(interventionId),
  // Local time for "until 5pm": read here, never in the pure core (PARSER_SPEC §2).
  tzOffsetMin: () => -new Date().getTimezoneOffset(),
  overlay: {
    takeResponse: (nonce, sender) => overlayAdapter.takeResponse(nonce, sender),
    respond: async (pending, payload) => {
      // The user answered: the overlay comes down by its own hand, so this module's memory
      // is cleared and nothing is recorded here — `handle` records the real answer.
      overlayLife.forget();
      return overlayResponses.handle(pending, payload);
    },
  },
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
  // D-092: the overlay's TTL is the shell's own timer, not one of the reducer's
  // `AlarmName`s — nothing in core knows an overlay exists. Handled here and never
  // submitted, so the engine's alarm union stays closed.
  if (alarm.name === OVERLAY_TTL_ALARM) {
    void overlayLife.ttlElapsed().catch(() => undefined);
    return;
  }
  void submit({ kind: "alarm", name: alarm.name });
});

chrome.idle.onStateChanged.addListener((state) => {
  void submit({ kind: "idle", state, at: systemClock.now() });
});

/**
 * `Alt+Shift+M` (FR-I11). Registered at the top level like every other listener, so
 * Chrome can wake the worker for it. It must not throw with no session: `runMuteAndPause`
 * resolves with the reducer's refusal and shows nothing.
 */
chrome.commands.onCommand.addListener((command) => {
  if (command !== MUTE_AND_PAUSE) return;
  void runMuteAndPause({
    readMuteMinutes: async () => {
      const engine = await boot.engine();
      return (await engine.run((repos) => repos.prefs.get())).prefs.shortcutMuteMin;
    },
    send: (payload) => submit({ kind: "command", command: { type: "mute.set", payload } }),
    notifications: effectPorts.notifications,
  });
});

/**
 * The check-in's button (FR-I5, D-078). The notification id is per session, so which
 * intervention a click belongs to is resolved by the engine — from **storage**, not from
 * memory (D-079). A check-in still on screen after the worker that created it has died
 * used to return early here and do nothing at all: the user answered and was ignored.
 *
 * `null` means this notification cannot be answered — no readable session, a leftover
 * from a previous session, or no check-in on record — and the notification is cleared,
 * so a button that can no longer do anything stops being a button. That is the feedback
 * half of the defect, and it is deliberately **not** a fallback to
 * `recovery.focusLastTab`: D-074 lets the *panel* navigate without an id because the
 * panel is showing a live drifted status for the session in front of the user, so only
 * the id is missing. Here, `null` means the context itself is gone or belongs to another
 * session — the last relevant tab, if any, is a different task's — and sending someone
 * to an unrelated tab because they pressed a dead button is a surprise, not a service.
 */
chrome.notifications.onButtonClicked.addListener((notificationId, buttonIndex) => {
  void (async () => {
    if (!notificationId.startsWith("fb.alert.")) return;
    const response = responseForButton(buttonIndex);
    if (response === null) return;
    const engine = await boot.engine().catch(() => null);
    const checkIn = engine === null ? null : await engine.checkInForNotification(notificationId).catch(() => null);
    if (checkIn === null) {
      await effectPorts.notifications.clear(notificationId).catch(() => undefined);
      return;
    }
    await responder.respond({ interventionId: checkIn.interventionId, response });
  })();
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
  // API_CONTRACTS §4.8: a navigation in the overlay's own tab is a dismissal.
  if (changeInfo.url !== undefined) void overlayTabGone(tabId).catch(() => undefined);
});

chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  handlers.onReplaced(addedTabId, removedTabId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  handlers.onRemoved(tabId);
  void overlayTabGone(tabId).catch(() => undefined);
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  handlers.onFocusChanged(windowId);
});

chrome.windows.onRemoved.addListener((windowId) => {
  handlers.onWindowRemoved(windowId);
});
