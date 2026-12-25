/**
 * Chrome implementations of the effect ports (src/shell/engine/ports.ts). Thin,
 * explicit wrappers: every chrome API is called directly (lint fb/chrome-access).
 * Not unit-tested (no logic beyond argument mapping); exercised by the e2e test.
 */
import { detectionIntervalSec } from "../../core/session";
import type { IdleStateName } from "../../core/types";
import type {
  ActionPort,
  AlarmsPort,
  EffectPorts,
  NotificationsPort,
  SignalsPort,
  TabTitlePort,
} from "../engine/ports";
import { kvSnapshotPort } from "../engine/snapshotPort";
import { chromeSessionArea } from "../storage/kv";

/** `persistAcrossSessions` is passed (as true) only when the browser supports it (SD-1). */
export function chromeAlarms(persistAcrossSessions: boolean): AlarmsPort {
  const persist = persistAcrossSessions ? { persistAcrossSessions: true } : {};
  return {
    create: (name, spec) =>
      "when" in spec
        ? chrome.alarms.create(name, { when: spec.when, ...persist })
        : chrome.alarms.create(name, { delayInMinutes: spec.periodMin, periodInMinutes: spec.periodMin, ...persist }),
    clear: async (name) => {
      await chrome.alarms.clear(name);
    },
  };
}

export const chromeNotifications: NotificationsPort = {
  create: async (id, content) => {
    await chrome.notifications.create(id, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/icon128.png"),
      title: content.title,
      message: content.message,
      priority: 0,
    });
  },
  clear: async (id) => {
    await chrome.notifications.clear(id);
  },
  exists: async (id) => Object.hasOwn(await chrome.notifications.getAll(), id),
  listIds: async () => Object.keys(await chrome.notifications.getAll()),
};

export const chromeAction: ActionPort = {
  setBadgeText: (text) => chrome.action.setBadgeText({ text }),
  setBadgeColors: async (background, text) => {
    await chrome.action.setBadgeBackgroundColor({ color: background });
    await chrome.action.setBadgeTextColor({ color: text });
  },
  setTitle: (title) => chrome.action.setTitle({ title }),
};

/**
 * The two raw attention signals for Startup (ATTENTION_SPEC §2.1). Each call is
 * independent: one failing must not hide the other, so the reducer keeps whatever it
 * could not re-read.
 */
export const chromeSignals: SignalsPort = {
  read: async (idleThresholdSec) => {
    const [idle, win] = await Promise.allSettled([
      chrome.idle.queryState(detectionIntervalSec(idleThresholdSec)),
      chrome.windows.getLastFocused({ populate: false }),
    ]);
    const idleState: IdleStateName | undefined = idle.status === "fulfilled" ? idle.value : undefined;
    const browserFocused = win.status === "fulfilled" ? win.value.focused : undefined;
    return {
      ...(idleState !== undefined && { idleState }),
      ...(browserFocused !== undefined && { browserFocused }),
    };
  },
};

/**
 * `chrome.tabs.get` for the recovery acknowledgement (FR-R1). A closed tab rejects, and
 * a rejection is "the tab has gone away": the caller falls through to the objective.
 * The url and title stay in memory for the length of one notification (D-015).
 */
export const chromeTabTitle: TabTitlePort = {
  read: async (tabId) => {
    const tab = await chrome.tabs.get(tabId);
    return {
      ...(tab.url !== undefined && { url: tab.url }),
      ...(tab.title !== undefined && { title: tab.title }),
      windowId: tab.windowId,
      incognito: tab.incognito,
    };
  },
};

/** `idle.setDetectionInterval` accepts 15 s or more (FR-M3); prefs already enforce 15–1800. */
export function setDetectionInterval(seconds: number): void {
  try {
    chrome.idle.setDetectionInterval(detectionIntervalSec(seconds));
  } catch {
    // Not fatal: the default (60 s) stays in effect.
  }
}

export function chromeEffectPorts(options: { persistAcrossSessions: boolean }): EffectPorts {
  return {
    alarms: chromeAlarms(options.persistAcrossSessions),
    notifications: chromeNotifications,
    action: chromeAction,
    snapshot: kvSnapshotPort(chromeSessionArea()),
    tabs: chromeTabTitle,
  };
}
