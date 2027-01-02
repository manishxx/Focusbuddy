/**
 * Adapter interfaces the effect runner drives (ARCHITECTURE §3 shell/adapters).
 * Chrome implementations: src/shell/adapters/chrome.ts. Tests use in-memory fakes.
 * Every method may reject; the runner turns a rejection into a diag code.
 */
import type { UiSnapshot } from "../../core/session";
import type { IdleStateName } from "../../core/types";
import type { OverlayRefusal } from "../adapters/overlay";

export type AlarmSpec = { when: number } | { periodMin: number };

export interface AlarmsPort {
  /** Creates or replaces the named alarm. */
  create(name: string, spec: AlarmSpec): Promise<void>;
  clear(name: string): Promise<void>;
}

/**
 * `buttons` are the check-in's two actions (FR-I5); `requireInteraction` keeps a level-2
 * notification on screen until it is answered. Both are optional, so every notification
 * that existed before Day 15 passes exactly what it passed before.
 */
export type NotificationContent = {
  title: string;
  message: string;
  buttons?: readonly string[];
  requireInteraction?: boolean;
};

export interface NotificationsPort {
  /** Creates or replaces the notification with this id. */
  create(id: string, content: NotificationContent): Promise<void>;
  clear(id: string): Promise<void>;
  /** True if a notification with this id is currently shown (review F5). */
  exists(id: string): Promise<boolean>;
  /** Ids of every notification this extension currently shows (review F6). */
  listIds(): Promise<string[]>;
}

export interface ActionPort {
  setBadgeText(text: string): Promise<void>;
  setBadgeColors(background: string, text: string): Promise<void>;
  setTitle(title: string): Promise<void>;
}

export interface SnapshotPort {
  /** The stored snapshot, unvalidated (undefined when absent). */
  read(): Promise<unknown>;
  publish(snapshot: UiSnapshot): Promise<void>;
}

/** DATA_MODEL §6 step 2: the context-menu state goes with the badge and the title. */
export interface ContextMenusPort {
  removeAll(): Promise<void>;
}

/** DATA_MODEL §6 step 3. Both are best effort: Day 09 ships no overlay and no audio. */
export interface TeardownPort {
  /** Removes any overlay, per tab, only where one was injected. */
  removeOverlays(): Promise<void>;
  /** Closes the offscreen document if one is open. */
  closeOffscreen(): Promise<void>;
}

/**
 * The two raw attention signals, re-read at startup reconciliation
 * (ATTENTION_SPEC §2.1): `chrome.idle.queryState(idleThresholdSec)` and
 * `chrome.windows.getLastFocused().focused`. Either field may be absent when the
 * call failed; the reducer then keeps what is stored.
 */
export interface SignalsPort {
  read(idleThresholdSec: number): Promise<{ idleState?: IdleStateName; browserFocused?: boolean }>;
}

/**
 * One tab's live url and title, for the recovery acknowledgement (FR-R1, DRIFT_SPEC
 * §4). `chrome.tabs.get`, wrapped: the values are used once and dropped, and none of
 * them is ever persisted or logged (D-015, D-028). `null` means the tab has gone away.
 * `windowId` and `incognito` are here because the title gate feeds this straight into
 * `observe()` (ADR-0008), which needs a whole `RawObservation` — an incognito tab must
 * reach the pipeline as one, not as an ordinary page.
 */
export interface TabTitlePort {
  read(tabId: number): Promise<{ url?: string; title?: string; windowId?: number; incognito?: boolean } | null>;
}

/** OBSERVATION_SPEC §6 step 7: `permissions.remove` needs a user gesture, so never here. */
export interface PermissionsPort {
  /** True when the optional host permission is held. */
  hasHostPermission(): Promise<boolean>;
}

/**
 * Why no overlay was shown (OVERLAY_SPEC §2). The adapter's own `OverlayRefusal`, imported
 * as a type so the engine keeps no runtime dependency on the adapter: the engine's business
 * with the overlay is one call and five possible answers, two of which are a notice the
 * panel has rendered since Day 13 and nothing has ever raised (D-094).
 */
export type OverlayShowResult = { ok: true } | { ok: false; refusal: OverlayRefusal };

/**
 * The Strict overlay, as the effect runner needs it (D-093).
 *
 * The request is a level-3 intervention and the tab its drift is about, and nothing else:
 * the countdown and every string belong to the shell, which owns the preferences and the
 * message bank (ADR-0007). `show` resolves for every refusal it can name rather than
 * throwing, so a refusal is a result and only a crash is an error.
 */
export type OverlayPort = {
  show(request: { interventionId: string; tabId: number; taskLabel: string }): Promise<OverlayShowResult>;
};

/**
 * Why no sound was played (AUDIO_SPEC §4). Three answers, and they are three different
 * facts the record has to be able to tell apart:
 *
 * - `disabled` — `prefs.sound.enabled` went false between the decision and the delivery.
 *   The user's own choice, and the only one of the three they can undo.
 * - `unavailable` — there is no offscreen document answering, or its `AudioContext` will
 *   not reach `running`. Chrome refused the channel.
 * - `failed` — something else went wrong; the honest answer when the reply makes no sense.
 *
 * None of them is a throw: a refusal the adapter can name is a **result**, exactly as the
 * overlay's is, so only a crash reaches the runner's catch.
 */
export type SoundRefusal = "disabled" | "unavailable" | "failed";

export type SoundPlayResult = { ok: true } | { ok: false; refusal: SoundRefusal };

/**
 * The level-2 check-in sound (AUDIO_SPEC §4, FR-I9, ADR-0012).
 *
 * `play` takes nothing. The tone and the volume are preferences, which the shell owns and
 * reads at the moment of delivery (ADR-0007); core knows only that a sound is due. There is
 * no `stop`, no handle and no id, and that absence is the design: **a sound is
 * fire-and-forget.** It ends by itself in under a second, so there is nothing to reconcile
 * against session state and no `removeStale` analogue — ADR-0011 exists because the
 * overlay's *persistent* on-screen presence was reconciled against `pending`, and the
 * overlay needed reconciling precisely because it persists. The sound does not. The
 * correct amount of reconciliation here is none.
 */
export type SoundPort = {
  play(): Promise<SoundPlayResult>;
};

export type EffectPorts = {
  alarms: AlarmsPort;
  notifications: NotificationsPort;
  action: ActionPort;
  snapshot: SnapshotPort;
  /** Optional: absent means a recovery falls through to the objective (no title read). */
  tabs?: TabTitlePort;
  /**
   * Optional: absent means a level-3 decision delivers its notification and no overlay —
   * every build before Day 16, and every test that is not about the overlay. The record
   * then names the channels that ran and claims no `"overlay"`, which is the honest answer
   * rather than a special case (D-088).
   */
  overlay?: OverlayPort;
  /**
   * Optional: absent means a level-2 decision delivers its notification and no sound —
   * every build before Day 17, and every test that is not about the sound. The record then
   * claims no `"sound"`, which is the honest answer rather than a special case (D-088).
   */
  sound?: SoundPort;
};

/** The extra ports only the delete-all flow needs (all optional: absent = skipped). */
export type DeletePorts = {
  contextMenus?: ContextMenusPort;
  teardown?: TeardownPort;
  permissions?: PermissionsPort;
};
