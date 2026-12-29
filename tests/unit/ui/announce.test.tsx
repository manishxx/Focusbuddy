// @vitest-environment jsdom
/**
 * PANEL_SPEC §5 test 3 and §4.8, UX_GUIDELINES §4 and U2: `unsure` changes the words and
 * nothing else — no announcement. A property over every status the panel can show.
 */
import { cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { format, type MessageKey } from "../../../src/core/messages";
import type { SnapshotSession, SnapshotStatus } from "../../../src/core/session";
import { statusKeyFor } from "../../../src/ui/sidepanel/parts";
import { installChrome, MIN, NOW, renderPanel, SESSION, snapshot, uninstallChrome } from "./helpers";

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  uninstallChrome();
  vi.useRealTimers();
});

const STATUSES: readonly SnapshotStatus[] = ["on_task", "unsure", "drift_pending", "drifted", "recovering", "excluded"];

/** UX_GUIDELINES §4, "Announced?": only these rows are announced. */
const ANNOUNCED: readonly MessageKey[] = ["status.drifted", "status.recovering", "status.paused", "status.break"];

type Case = { name: string; patch: Partial<SnapshotSession>; key: MessageKey };

const CASES: readonly Case[] = [
  { name: "on_task", patch: { status: "on_task" }, key: "status.on_task" },
  { name: "unsure", patch: { status: "unsure" }, key: "status.unsure" },
  { name: "drift_pending", patch: { status: "drift_pending" }, key: "status.drift_pending" },
  { name: "drifted", patch: { status: "drifted" }, key: "status.drifted" },
  { name: "recovering", patch: { status: "recovering" }, key: "status.recovering" },
  { name: "excluded", patch: { status: "excluded" }, key: "status.excluded" },
  { name: "IDLE", patch: { attention: "IDLE" }, key: "status.idle" },
  { name: "LOCKED", patch: { attention: "LOCKED" }, key: "status.locked" },
  { name: "BROWSER_UNFOCUSED", patch: { attention: "BROWSER_UNFOCUSED" }, key: "status.unfocused" },
  { name: "PAUSED", patch: { state: "PAUSED", pausedAt: NOW }, key: "status.paused" },
  { name: "ON_BREAK", patch: { state: "ON_BREAK", breakEndsAt: NOW + 5 * MIN }, key: "status.break" },
];

/** Every status the panel can show is covered above. */
expectStatusesCovered();
function expectStatusesCovered(): void {
  const covered = new Set(CASES.map((c) => c.name));
  for (const status of STATUSES) if (!covered.has(status)) throw new Error(`status ${status} is untested`);
}

describe("the announcement rule (§4.8)", () => {
  it.each(CASES.map((c) => [c.name, c] as const))("%s: the words are on screen", async (_name, testCase) => {
    installChrome({ value: snapshot(testCase.patch) });
    const view = renderPanel();
    const visible = (): string => view.container.querySelector(".fb-status")?.textContent ?? "";
    await waitFor(() => {
      expect(visible()).toContain(format(testCase.key));
    });

    const live = view.container.querySelector('[role="status"]');
    expect(live).not.toBeNull();
    // The visible line is never itself a live region (UX_GUIDELINES §4).
    expect(view.container.querySelector(".fb-status")?.getAttribute("role")).toBeNull();

    if (ANNOUNCED.includes(testCase.key)) {
      expect(live?.textContent).toBe(format(testCase.key));
    } else {
      // U2: a screen reader hears nothing for a guess, or for a mere change of tab.
      expect(live?.textContent).toBe("");
    }
  });

  it("leaves the live region empty for unsure while the words are on screen", async () => {
    installChrome({ value: snapshot({ status: "unsure" }) });
    const view = renderPanel();
    await waitFor(() => {
      expect(view.container.querySelector(".fb-status")?.textContent).toContain(format("status.unsure"));
    });
    expect(view.container.querySelector('[role="status"]')?.textContent).toBe("");
  });

  it("gives attention precedence over the quiet statuses while ACTIVE", () => {
    expect(statusKeyFor({ ...SESSION, attention: "LOCKED" })).toBe("status.locked");
    expect(statusKeyFor({ ...SESSION, attention: "BROWSER_UNFOCUSED" })).toBe("status.unfocused");
    expect(statusKeyFor({ ...SESSION, attention: "IDLE", status: "on_task" })).toBe("status.idle");
    expect(statusKeyFor({ ...SESSION, attention: "IDLE", status: "unsure" })).toBe("status.idle");
    expect(statusKeyFor({ ...SESSION, attention: "IDLE", status: "excluded" })).toBe("status.idle");
    // The accumulator is paused while the user is away, so "nothing is checked until you are
    // back" is the true sentence here, and drift_pending is announced either way.
    expect(statusKeyFor({ ...SESSION, attention: "IDLE", status: "drift_pending" })).toBe("status.idle");
  });

  /**
   * Day 13 ruling (PANEL_SPEC §4.8 as corrected): attention wins over `on_task`, `unsure`,
   * `excluded` and `drift_pending`, and the drift words win for `drifted` and `recovering`.
   * A check-in is waiting in those two, so the attention sentence would be false, and both
   * are announced rows in UX_GUIDELINES §4.
   */
  it("keeps the drifted words, and the announcement, when the user goes idle", async () => {
    installChrome({ value: snapshot({ status: "drifted", attention: "ACTIVE_INPUT" }) });
    const view = renderPanel();
    await waitFor(() => {
      expect(view.container.querySelector('[role="status"]')?.textContent).toBe(format("status.drifted"));
    });

    // Same session, same waiting check-in, user steps away from the keyboard.
    installChrome({ value: snapshot({ status: "drifted", attention: "IDLE" }) });
    cleanup();
    const idle = renderPanel();
    await waitFor(() => {
      expect(idle.container.querySelector(".fb-status")?.textContent).toContain(format("status.drifted"));
    });
    expect(idle.container.querySelector(".fb-status")?.textContent).not.toContain(format("status.idle"));
    // The announcement the user may be part-way through is not withdrawn.
    expect(idle.container.querySelector('[role="status"]')?.textContent).toBe(format("status.drifted"));
  });

  it("applies the drift-first order that statusOf itself applies inside the snapshot", () => {
    for (const attention of ["IDLE", "LOCKED", "BROWSER_UNFOCUSED", "ACTIVE_INPUT"] as const) {
      expect(statusKeyFor({ ...SESSION, status: "drifted", attention })).toBe("status.drifted");
      expect(statusKeyFor({ ...SESSION, status: "recovering", attention })).toBe("status.recovering");
    }
  });

  it("gives the session state precedence over attention when it is not ACTIVE", () => {
    expect(statusKeyFor({ ...SESSION, state: "PAUSED", attention: "IDLE" })).toBe("status.paused");
    expect(statusKeyFor({ ...SESSION, state: "ON_BREAK", attention: "IDLE" })).toBe("status.break");
  });
});
