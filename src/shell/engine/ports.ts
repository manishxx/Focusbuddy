/**
 * Adapter interfaces the effect runner drives (ARCHITECTURE §3 shell/adapters).
 * Chrome implementations: src/shell/adapters/chrome.ts. Tests use in-memory fakes.
 * Every method may reject; the runner turns a rejection into a diag code.
 */
import type { UiSnapshot } from "../../core/session";
import type { IdleStateName } from "../../core/types";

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

export type EffectPorts = {
  alarms: AlarmsPort;
  notifications: NotificationsPort;
  action: ActionPort;
  snapshot: SnapshotPort;
  /** Optional: absent means a recovery falls through to the objective (no title read). */
  tabs?: TabTitlePort;
};

/** The extra ports only the delete-all flow needs (all optional: absent = skipped). */
export type DeletePorts = {
  contextMenus?: ContextMenusPort;
  teardown?: TeardownPort;
  permissions?: PermissionsPort;
};
