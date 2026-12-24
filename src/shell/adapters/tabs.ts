/**
 * Tabs and windows ports (OBSERVATION_SPEC §2.3) plus their Chrome implementations.
 *
 * The resolver reads Chrome through these two interfaces only, so it can be unit
 * tested with fakes that *count every call* — which is how AC-20 is proven: with no
 * session, the count must stay at zero.
 *
 * Only the fields the pipeline needs are carried over, and the URL and title stay in
 * memory: nothing here writes anything anywhere.
 */

/** The window types that count as browsing (§2.3 step 3). */
export const OBSERVED_WINDOW_TYPES: readonly string[] = ["normal", "app"];

export type TabInfo = {
  id?: number;
  windowId: number;
  /** Raw, in memory only. Absent when the tab has not committed a URL. */
  url?: string;
  /** Raw, in memory only. */
  title?: string;
  incognito: boolean;
  active: boolean;
};

export type WindowInfo = {
  id: number;
  focused: boolean;
  /** "normal" | "popup" | "panel" | "app" | "devtools" */
  type?: string;
  incognito: boolean;
};

export interface TabsPort {
  /** The active tab of one window (at most one). */
  queryActive(windowId: number): Promise<TabInfo[]>;
}

export interface WindowsPort {
  /** The last focused window, or null when there is none. */
  getLastFocused(): Promise<WindowInfo | null>;
  /** chrome.windows.WINDOW_ID_NONE. */
  readonly noneId: number;
}

const tabInfo = (t: chrome.tabs.Tab): TabInfo => ({
  ...(t.id !== undefined && { id: t.id }),
  windowId: t.windowId,
  ...(t.url !== undefined && { url: t.url }),
  ...(t.title !== undefined && { title: t.title }),
  incognito: t.incognito,
  active: t.active,
});

export const chromeTabs: TabsPort = {
  queryActive: async (windowId) => {
    const tabs = await chrome.tabs.query({ active: true, windowId });
    return tabs.map(tabInfo);
  },
};

/** A factory, not a constant, so importing this module never touches `chrome`. */
export function chromeWindowsPort(): WindowsPort {
  return {
    getLastFocused: async () => {
      // populate: false — the tab list comes from tabs.query, which is cheaper and is
      // the only call allowed to see tab URLs.
      const w = await chrome.windows.getLastFocused({ populate: false });
      if (w.id === undefined) return null;
      return {
        id: w.id,
        focused: w.focused,
        incognito: w.incognito,
        ...(w.type !== undefined && { type: w.type }),
      };
    },
    noneId: chrome.windows.WINDOW_ID_NONE,
  };
}
