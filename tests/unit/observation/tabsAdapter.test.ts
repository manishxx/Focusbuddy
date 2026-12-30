// m12: src/shell/adapters/tabs.ts is in the coverage gate now, so the two Chrome-backed
// ports get real tests instead of being e2e-only. They are thin, and what matters is
// exactly what the thinness is for: only `active: true` is queried, `populate: false` is
// passed (the tab list must come from tabs.query, the one call allowed to see URLs), and
// optional fields stay absent rather than becoming `undefined`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { chromeTabFocus, chromeTabs, chromeWindowsPort, OBSERVED_WINDOW_TYPES } from "../../../src/shell/adapters/tabs";

type ChromeStub = {
  tabs: { query: (q: unknown) => Promise<unknown[]> };
  windows: { getLastFocused: (q: unknown) => Promise<unknown>; WINDOW_ID_NONE: number };
};

const globals = globalThis as unknown as { chrome?: ChromeStub };

function stub(over: Partial<ChromeStub> = {}): { queries: unknown[] } {
  const queries: unknown[] = [];
  globals.chrome = {
    tabs: {
      query: (q) => {
        queries.push(q);
        return Promise.resolve([]);
      },
    },
    windows: {
      getLastFocused: (q) => {
        queries.push(q);
        return Promise.resolve({ id: 1, focused: true, incognito: false, type: "normal" });
      },
      WINDOW_ID_NONE: -1,
    },
    ...over,
  };
  return { queries };
}

afterEach(() => {
  delete globals.chrome;
  vi.restoreAllMocks();
});

describe("chromeTabs", () => {
  it("queries only the active tab of one window and maps the fields", async () => {
    const s = stub({
      tabs: {
        query: () =>
          Promise.resolve([
            { id: 7, windowId: 1, url: "https://a.example/x", title: "A", incognito: false, active: true },
          ]),
      },
    });
    expect(await chromeTabs.queryActive(1)).toEqual([
      { id: 7, windowId: 1, url: "https://a.example/x", title: "A", incognito: false, active: true },
    ]);
    expect(s.queries).toEqual([]);
  });

  it("passes { active: true, windowId } and nothing else", async () => {
    const s = stub();
    expect(await chromeTabs.queryActive(42)).toEqual([]);
    expect(s.queries).toEqual([{ active: true, windowId: 42 }]);
  });

  it("leaves id, url and title absent when Chrome omits them (a discarded tab)", async () => {
    stub({ tabs: { query: () => Promise.resolve([{ windowId: 1, incognito: true, active: false }]) } });
    const [tab] = await chromeTabs.queryActive(1);
    expect(tab).toEqual({ windowId: 1, incognito: true, active: false });
    expect(tab !== undefined && "url" in tab).toBe(false);
    expect(tab !== undefined && "title" in tab).toBe(false);
  });
});

describe("chromeWindowsPort", () => {
  it("asks for the last focused window without populating its tabs", async () => {
    const s = stub();
    const port = chromeWindowsPort();
    expect(await port.getLastFocused()).toEqual({ id: 1, focused: true, incognito: false, type: "normal" });
    expect(s.queries).toEqual([{ populate: false }]);
    expect(port.noneId).toBe(-1);
  });

  it("returns null when the window has no id", async () => {
    stub({
      windows: {
        getLastFocused: () => Promise.resolve({ focused: true, incognito: false }),
        WINDOW_ID_NONE: -1,
      },
    });
    expect(await chromeWindowsPort().getLastFocused()).toBeNull();
  });

  it("omits an absent window type, so the resolver's filter can tell", async () => {
    stub({
      windows: {
        getLastFocused: () => Promise.resolve({ id: 3, focused: false, incognito: true }),
        WINDOW_ID_NONE: -1,
      },
    });
    const w = await chromeWindowsPort().getLastFocused();
    expect(w).toEqual({ id: 3, focused: false, incognito: true });
    expect(w !== null && "type" in w).toBe(false);
    expect(OBSERVED_WINDOW_TYPES).toEqual(["normal", "app"]);
  });
});

describe("chromeTabFocus (FR-R2)", () => {
  it("activates the tab and brings its window forward", async () => {
    const calls: unknown[] = [];
    globals.chrome = {
      tabs: {
        query: () => Promise.resolve([]),
        update: (tabId: number, props: unknown) => {
          calls.push(["tabs.update", tabId, props]);
          return Promise.resolve({ windowId: 12 });
        },
      },
      windows: {
        getLastFocused: () => Promise.resolve({ id: 1, focused: true, incognito: false }),
        WINDOW_ID_NONE: -1,
        update: (windowId: number, props: unknown) => {
          calls.push(["windows.update", windowId, props]);
          return Promise.resolve({});
        },
      },
    } as unknown as ChromeStub;
    expect(await chromeTabFocus.focus(9)).toBe(true);
    // Both halves: a tab made active in a window nobody can see is not "back to task".
    expect(calls).toEqual([
      ["tabs.update", 9, { active: true }],
      ["windows.update", 12, { focused: true }],
    ]);
  });

  it("a tab that has gone away is `false`, not a rejection", async () => {
    globals.chrome = {
      tabs: { query: () => Promise.resolve([]), update: () => Promise.reject(new Error("No tab with id")) },
      windows: { getLastFocused: () => Promise.resolve(null), WINDOW_ID_NONE: -1 },
    } as unknown as ChromeStub;
    expect(await chromeTabFocus.focus(9)).toBe(false);
  });
});
