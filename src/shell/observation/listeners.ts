/**
 * The six Chrome event handlers (OBSERVATION_SPEC §2.1), as plain functions so they
 * can be unit tested without Chrome and registered synchronously at the SW top level.
 *
 * | Event | Action |
 * |---|---|
 * | `tabs.onActivated` | resolve (the resolver checks the focused window itself) |
 * | `tabs.onUpdated` | resolve only for `url`, `title` or `status === "complete"` |
 * | `tabs.onReplaced` | resolve for `addedTabId` (prerender / back-forward swap, T21) |
 * | `tabs.onRemoved` | drop the tab's dedup entry; resolve |
 * | `windows.onFocusChanged` | `WINDOW_ID_NONE` → focus lost; else resolve |
 * | `windows.onRemoved` | drop that window's dedup entries; resolve |
 *
 * **Every handler returns before touching any other Chrome API when the gate is
 * `"off"`** (AC-20). No polling, no `setInterval`, no alarm belongs here (FR-M1).
 *
 * `tabs.onUpdated` is registered without a filter: `UpdateFilter` is not in the
 * minimum Chrome 120 surface, and the `changeInfo` test below is cheaper than the risk.
 */
import type { Gate } from "./gate";
import type { Resolver } from "./resolver";

/** The only `changeInfo` keys that can mean a context change (§2.1). */
export const OBSERVED_CHANGE_KEYS: readonly string[] = ["url", "title"];

export function isObservableChange(changeInfo: Readonly<Record<string, unknown>>): boolean {
  if (OBSERVED_CHANGE_KEYS.some((k) => changeInfo[k] !== undefined)) return true;
  return changeInfo.status === "complete";
}

export type ObservationHandlers = {
  onActivated(info: { tabId: number; windowId: number }): void;
  onUpdated(tabId: number, changeInfo: Readonly<Record<string, unknown>>): void;
  onReplaced(addedTabId: number, removedTabId: number): void;
  onRemoved(tabId: number): void;
  onFocusChanged(windowId: number): void;
  onWindowRemoved(windowId: number): void;
};

export function createHandlers(deps: { gate: Gate; resolver: Resolver; windowIdNone: number }): ObservationHandlers {
  const { gate, resolver, windowIdNone } = deps;
  const off = (): boolean => gate.isOff();
  return {
    onActivated() {
      if (off()) return;
      resolver.resolve();
    },
    onUpdated(_tabId, changeInfo) {
      if (off()) return;
      if (!isObservableChange(changeInfo)) return;
      resolver.resolve();
    },
    onReplaced(_addedTabId, removedTabId) {
      if (off()) return;
      // The old tab id is gone, so its dedup entry would never match again.
      resolver.forgetTab(removedTabId);
      resolver.resolve();
    },
    onRemoved(tabId) {
      if (off()) return;
      resolver.forgetTab(tabId);
      resolver.resolve();
    },
    onFocusChanged(windowId) {
      if (off()) return;
      if (windowId === windowIdNone) {
        resolver.focusChanged(false);
        return;
      }
      resolver.focusChanged(true);
      resolver.resolve();
    },
    onWindowRemoved(windowId) {
      if (off()) return;
      resolver.forgetWindow(windowId);
      resolver.resolve();
    },
  };
}
