// Fake tabs/windows adapters that COUNT every call, which is how AC-20 is proven:
// with no session, the count must stay at zero after the single gate read.
import type { TabInfo, TabsPort, WindowInfo, WindowsPort } from "../../../src/shell/adapters/tabs";
import type { Timer } from "../../../src/shell/observation/resolver";

export const WINDOW_ID_NONE = -1;

export type FakeChrome = {
  tabs: TabsPort;
  windows: WindowsPort;
  /** Every call, in order, e.g. "windows.getLastFocused", "tabs.query:1". */
  calls: string[];
  /** The windows the fake browser has, by id. */
  windowList: Map<number, WindowInfo>;
  /** The active tab of each window. */
  activeTab: Map<number, TabInfo>;
  /** Makes the next call reject. */
  broken: boolean;
};

export function fakeChrome(): FakeChrome {
  const f: FakeChrome = {
    calls: [],
    windowList: new Map(),
    activeTab: new Map(),
    broken: false,
    tabs: {
      queryActive: (windowId) => {
        f.calls.push(`tabs.query:${windowId}`);
        if (f.broken) return Promise.reject(new Error("tabs failed"));
        const tab = f.activeTab.get(windowId);
        return Promise.resolve(tab === undefined ? [] : [tab]);
      },
    },
    windows: {
      noneId: WINDOW_ID_NONE,
      getLastFocused: () => {
        f.calls.push("windows.getLastFocused");
        if (f.broken) return Promise.reject(new Error("windows failed"));
        // Chrome returns the last focused window even when the browser is blurred,
        // with `focused: false`; the resolver is the one that stops on that.
        const all = [...f.windowList.values()];
        return Promise.resolve(all.find((w) => w.focused) ?? all[all.length - 1] ?? null);
      },
    },
  };
  return f;
}

export function addWindow(f: FakeChrome, id: number, over: Partial<WindowInfo> = {}): void {
  for (const w of f.windowList.values()) w.focused = false;
  f.windowList.set(id, { id, focused: true, type: "normal", incognito: false, ...over });
}

export function setTab(f: FakeChrome, windowId: number, over: Partial<TabInfo> = {}): TabInfo {
  const tab: TabInfo = {
    id: windowId * 100,
    windowId,
    url: "https://docs.example.com/report",
    title: "Quarterly report",
    incognito: false,
    active: true,
    ...over,
  };
  f.activeTab.set(windowId, tab);
  return tab;
}

/**
 * A timer queue the test drains by hand, so coalescing and the rate limit are tested
 * without waiting. `now` moves only when the test says so.
 */
export type FakeTimers = {
  schedule: (run: () => void, ms: number) => Timer;
  now: () => number;
  /** Runs every pending timer whose delay has elapsed, advancing time by `ms`. */
  advance: (ms: number) => void;
  pending: () => number;
};

export function fakeTimers(start: number): FakeTimers {
  let clock = start;
  let seq = 0;
  const queue = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => clock,
    schedule: (run, ms) => {
      const id = ++seq;
      queue.set(id, { at: clock + Math.max(0, ms), run });
      return { clear: () => queue.delete(id) };
    },
    advance: (ms) => {
      clock += ms;
      for (const [id, t] of [...queue].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at <= clock) {
          queue.delete(id);
          t.run();
        }
      }
    },
    pending: () => queue.size,
  };
}
