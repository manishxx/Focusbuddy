// @vitest-environment jsdom
/**
 * PANEL_SPEC §5 test 1 (rendering) and test 7 (validation): each snapshot renders its own
 * view and no other, `ENDING` cannot reach a page, and a malformed snapshot never renders
 * a session view.
 */
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { format } from "../../../src/core/messages";
import { buildSnapshot } from "../../../src/core/session";
import type { ActiveState } from "../../../src/core/types";
import { formatClock } from "../../../src/ui/shared/minutes";
import { heading, installChrome, NOW, renderPanel, snapshot, uninstallChrome } from "./helpers";

beforeEach(() => {
  // shouldAdvanceTime keeps Testing Library's waitFor polling while the clock is pinned.
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  uninstallChrome();
  vi.useRealTimers();
});

/** The headings that identify each view, so "no other view" can be asserted. */
const HEADINGS = {
  loading: format("panel.loading"),
  unavailable: format("panel.unavailable"),
  empty: format("panel.empty.title"),
  session: format("panel.session.title"),
};

async function panelFor(value: unknown): Promise<string> {
  installChrome({ value });
  const view = renderPanel();
  await waitFor(() => {
    expect(heading(view)).not.toBe(HEADINGS.loading);
  });
  return heading(view);
}

describe("text the user wrote (m5)", () => {
  const BIDI = "\u202E";

  it("is stripped of bidi controls and truncated, exactly as a message placeholder would be", async () => {
    installChrome({
      value: snapshot({
        taskLabel: `${BIDI}Write ${"the report ".repeat(30)}`,
        objective: `${BIDI}Draft ${"the introduction ".repeat(30)}`,
      }),
    });
    const view = renderPanel();
    await screen.findByText(format("panel.monitoring"));

    // The limits are `format()`'s own (UX_GUIDELINES §5 rule 10): task 40, objective 60.
    const task = view.container.querySelector(".fb-task")?.textContent ?? "";
    expect([...task]).toHaveLength(40);
    expect(task.endsWith("…")).toBe(true);
    const goal = view.container.querySelector(".fb-value")?.textContent ?? "";
    expect([...goal]).toHaveLength(60);
    expect(goal.endsWith("…")).toBe(true);
    // Nothing the user wrote can reorder the copy around it ("Trojan Source").
    expect(view.container.textContent).not.toContain(BIDI);
  });

  it("goes into the editing buffer whole, so a long value can still be edited", async () => {
    const objective = `Draft ${"the introduction ".repeat(30)}`;
    installChrome({ value: snapshot({ objective }) });
    const view = renderPanel();
    await screen.findByText(format("panel.monitoring"));
    const u = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    await u.click(screen.getByRole("button", { name: /^Goal/ }));
    expect(screen.getByLabelText(format("label.goal"))).toHaveProperty("value", objective);
    // The open field is an input, so the truncated button label it replaced is gone; the one
    // `.fb-value` left is the Next step field, which is still closed.
    expect(view.container.querySelectorAll(".fb-value")).toHaveLength(1);
  });
});

describe("the view is chosen from the snapshot alone (§4)", () => {
  it("shows the heading and nothing else until the first read completes (§4.0)", () => {
    installChrome({ value: snapshot(null) });
    const view = renderPanel();
    expect(heading(view)).toBe(HEADINGS.loading);
    expect(view.container.querySelectorAll("button")).toHaveLength(0);
  });

  it("shows §4.6 when the read throws, not the empty state", async () => {
    installChrome({ getRejects: true });
    const view = renderPanel();
    await waitFor(() => {
      expect(heading(view)).toBe(HEADINGS.unavailable);
    });
    expect(view.container.querySelectorAll("button")).toHaveLength(0);
    expect(screen.queryByText(format("panel.empty.label"))).toBeNull();
  });

  it("shows the empty state when there is no session at all", async () => {
    expect(await panelFor(undefined)).toBe(HEADINGS.empty);
    expect(screen.getByRole("button", { name: format("label.setUp") })).toBeTruthy();
  });

  it("shows the empty state when the snapshot carries no session", async () => {
    expect(await panelFor(snapshot(null))).toBe(HEADINGS.empty);
  });

  it.each([
    ["ACTIVE", { state: "ACTIVE" as const }, "status.on_task"],
    ["PAUSED", { state: "PAUSED" as const, pausedAt: NOW }, "status.paused"],
    ["ON_BREAK", { state: "ON_BREAK" as const, breakEndsAt: NOW + 300_000 }, "status.break"],
  ])("renders the %s view", async (_name, patch, statusKey) => {
    expect(await panelFor(snapshot(patch))).toBe(HEADINGS.session);
    // An announced status is on screen twice: the visible line and the live region (§4.8).
    expect(screen.getAllByText(format(statusKey as "status.on_task")).length).toBeGreaterThan(0);
  });

  it("renders the continue card, and no break control, for awaitingContinue (§4.4)", async () => {
    expect(await panelFor(snapshot({ state: "PAUSED", awaitingContinue: true, awaySince: NOW - 12 * 60_000 }))).toBe(
      HEADINGS.session,
    );
    expect(screen.getByRole("button", { name: format("continue.confirm") })).toBeTruthy();
    expect(screen.queryByRole("button", { name: format("action.break") })).toBeNull();
    expect(screen.queryByRole("button", { name: format("label.resumeSession") })).toBeNull();
  });

  it("shows the paused view, with Resume, when the pause is the user's own", async () => {
    expect(await panelFor(snapshot({ state: "PAUSED", pausedAt: NOW }))).toBe(HEADINGS.session);
    expect(screen.getByRole("button", { name: format("label.resumeSession") })).toBeTruthy();
    expect(screen.queryByRole("button", { name: format("continue.confirm") })).toBeNull();
  });

  it("shows the recovery card without a page title, and lets it be dismissed (§4.2, §6)", async () => {
    await panelFor(snapshot({ status: "recovering", nextStep: "Open the outline" }));
    // `recovery.title` and `status.recovering` are the same words, so both are on screen.
    expect(screen.getAllByText(format("recovery.title")).length).toBeGreaterThan(0);
    expect(
      screen.getByText(format("recovery.nextStep", { task: "Write the report", nextStep: "Open the outline" })),
    ).toBeTruthy();
    expect(screen.queryByText(format("recovery.returnToTab"))).toBeNull();

    // F6: it stays until the user dismisses it, and then it is gone.
    const u = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    await u.click(screen.getByRole("button", { name: format("label.dismiss") }));
    expect(
      screen.queryByText(format("recovery.nextStep", { task: "Write the report", nextStep: "Open the outline" })),
    ).toBeNull();
  });

  it("falls back to the objective line when there is no next step", async () => {
    await panelFor(snapshot({ status: "recovering" }));
    expect(
      screen.getByText(format("recovery.objective", { task: "Write the report", objective: "Draft the introduction" })),
    ).toBeTruthy();
  });

  it("shows the monitoring indicator in words whenever a session exists (AC-16)", async () => {
    await panelFor(snapshot({}));
    expect(screen.getByText(format("panel.monitoring"))).toBeTruthy();
  });

  it("shows no monitoring indicator when there is no session", async () => {
    await panelFor(snapshot(null));
    expect(screen.queryByText(format("panel.monitoring"))).toBeNull();
  });

  it("shows the muted line when mutedUntil is set", async () => {
    await panelFor(snapshot({ mutedUntil: NOW + 3_600_000 }));
    expect(screen.getByText(format("mute.status", { time: formatClock(NOW + 3_600_000) }))).toBeTruthy();
    expect(screen.getByRole("button", { name: format("mute.unmute") })).toBeTruthy();
  });

  it("takes a new snapshot from storage.onChanged without any runtime message", async () => {
    const fake = installChrome({ value: snapshot(null) });
    const view = renderPanel();
    await waitFor(() => {
      expect(heading(view)).toBe(HEADINGS.empty);
    });
    fake.publish(snapshot({}));
    await waitFor(() => {
      expect(heading(view)).toBe(HEADINGS.session);
    });
    expect(fake.sent).toHaveLength(0);
  });

  it("unsubscribes on unmount", async () => {
    const fake = installChrome({ value: snapshot(null) });
    const view = renderPanel();
    await waitFor(() => {
      expect(fake.listeners.length).toBe(1);
    });
    view.unmount();
    expect(fake.listeners).toHaveLength(0);
    expect(fake.removed).toBe(1);
  });
});

describe("ENDING never reaches a page (§4, test 1)", () => {
  it("the builder publishes session: null for an ending session", () => {
    const state = {
      schemaVersion: 1,
      session: {
        id: "sess-1",
        state: "ENDING",
        taskLabel: "Write the report",
        objective: "Draft the introduction",
        allowedHosts: [],
        keywords: [],
        mode: "gentle",
        startedAt: NOW - 600_000,
        plannedMin: 60,
        extensionsMin: 0,
        pauses: [],
      },
    } as unknown as ActiveState;
    expect(buildSnapshot(state, [], undefined, NOW).session).toBeNull();
  });

  it("an ENDING session forced into the key still renders the empty state", async () => {
    expect(await panelFor(snapshot({ state: "ENDING" }))).toBe(format("panel.empty.title"));
  });
});

describe("a malformed snapshot is never rendered as a session (§2.1, test 7)", () => {
  const session = { ...snapshot({}).session };
  it.each([
    ["a wrong contract version", { ...snapshot({}), v: 2 }],
    ["an unknown top-level key", { ...snapshot({}), extra: 1 }],
    ["a missing required field", { v: 1, at: NOW, notices: [] }],
    ["an unknown session key", { ...snapshot({}), session: { ...session, extra: true } }],
    ["a missing session field", { ...snapshot({}), session: { ...session, taskLabel: undefined } }],
    ["a session state outside the enum", { ...snapshot({}), session: { ...session, state: "GONE" } }],
    ["a status outside the enum", { ...snapshot({}), session: { ...session, status: "fine" } }],
    ["a mode outside the enum", { ...snapshot({}), session: { ...session, mode: "harsh" } }],
    ["an attention outside the enum", { ...snapshot({}), session: { ...session, attention: "AWAKE" } }],
    ["a non-numeric endsAt", { ...snapshot({}), session: { ...session, endsAt: "soon" } }],
    ["a non-boolean awaitingContinue", { ...snapshot({}), session: { ...session, awaitingContinue: "yes" } }],
    ["an unknown notice code", { ...snapshot({}), notices: [{ code: "boom", at: NOW }] }],
    ["notices that are not a list", { ...snapshot({}), notices: {} }],
    ["a value that is not an object", 42],
  ])("treats %s as unreadable, not as a session", async (_name, value) => {
    expect(await panelFor(value)).toBe(format("panel.unavailable"));
  });
});
