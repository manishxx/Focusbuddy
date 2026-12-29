// @vitest-environment jsdom
/**
 * PANEL_SPEC §5 test 4 (AC-13): with pointer events disabled, a session can be created,
 * paused, resumed and stopped by keyboard alone, and Escape leaves every inline confirm
 * without acting.
 */
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { format } from "../../../src/core/messages";
import { installChrome, MIN, NOW, renderPanel, snapshot, uninstallChrome, type FakeChrome } from "./helpers";

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
  // AC-13 is "keyboard only": no element in the panel may be clickable in this file.
  document.body.style.pointerEvents = "none";
});

afterEach(() => {
  cleanup();
  uninstallChrome();
  document.body.style.pointerEvents = "";
  vi.useRealTimers();
});

const user = () => userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
type User = ReturnType<typeof user>;

const nameOf = (el: Element | null): string =>
  el === null ? "" : (el.getAttribute("aria-label") ?? el.textContent ?? "");

/** Tabs forward until the named control has focus. Fails loudly rather than hanging. */
async function tabTo(u: User, name: string): Promise<Element> {
  for (let i = 0; i < 60; i++) {
    if (nameOf(document.activeElement).trim() === name) return document.activeElement as Element;
    await u.tab();
  }
  throw new Error(`never reached "${name}" by Tab; last was "${nameOf(document.activeElement)}"`);
}

/** Tabs forward until `target` has focus (for fields, whose name is their label). */
async function tabToField(u: User, target: Element): Promise<void> {
  for (let i = 0; i < 60; i++) {
    if (document.activeElement === target) return;
    await u.tab();
  }
  throw new Error("never reached the field by Tab");
}

describe("keyboard-only operation (AC-13)", () => {
  it("refuses a click, so the rest of this file proves keyboard operation", async () => {
    installChrome({ value: snapshot({}) });
    renderPanel();
    const pause = await screen.findByRole("button", { name: format("label.pauseSession") });
    await expect(user().click(pause)).rejects.toThrow(/pointer-events/i);
  });

  it("creates a session from the empty state", async () => {
    const fake: FakeChrome = installChrome({
      value: snapshot(null),
      reply: ({ id, type }) =>
        type === "parse.intent"
          ? {
              id,
              ok: true,
              data: {
                draft: {
                  taskLabel: "Write the report",
                  objective: "Draft the introduction",
                  allowedHosts: [],
                  keywords: [],
                  plannedMin: 60,
                },
                warnings: [],
              },
            }
          : { id, ok: true, data: { sessionId: "s1" } },
    });
    renderPanel();
    const u = user();
    await tabToField(u, await screen.findByLabelText(format("panel.empty.label")));
    await u.keyboard("write the report for an hour");
    await tabTo(u, format("label.setUp"));
    await u.keyboard("{Enter}");
    await screen.findByText(format("confirm.help"));
    await tabTo(u, format("label.start"));
    await u.keyboard("{Enter}");
    await waitFor(() => {
      expect(fake.sent.map((m) => m.type)).toEqual(["parse.intent", "session.start"]);
    });
  });

  it("pauses, resumes and stops a session", async () => {
    const fake = installChrome({ value: snapshot({}) });
    const view = renderPanel();
    const u = user();
    await screen.findByText(format("panel.monitoring"));

    await tabTo(u, format("label.pauseSession"));
    await u.keyboard("{Enter}");
    await waitFor(() => {
      expect(fake.sent).toHaveLength(1);
    });

    const region = view.container.querySelector('[role="status"]');
    fake.publish(snapshot({ state: "PAUSED", pausedAt: NOW }));
    await screen.findByRole("button", { name: format("label.resumeSession") });
    /*
     * M1. The snapshot unmounted the Pause button that had focus. Focus must not be left on
     * `<body>`, where Tab restarts from the top of the *document*: it is on the view's heading,
     * so the next Tab is the first control of the new view and a screen reader is at the top of
     * the panel. The tabbing below starts from there, with no help from the test.
     */
    await waitFor(() => {
      expect(document.activeElement).toBe(view.container.querySelector("h1"));
    });
    // And the live region is the same node it was: its words changed in place, which is the
    // only way a screen reader announces them (UX_GUIDELINES §4, M1).
    expect(view.container.querySelector('[role="status"]')).toBe(region);
    expect(region?.textContent).toBe(format("status.paused"));
    await tabTo(u, format("label.resumeSession"));
    await u.keyboard(" ");
    await waitFor(() => {
      expect(fake.sent).toHaveLength(2);
    });

    await tabTo(u, format("label.endSessionMenu"));
    await u.keyboard("{Enter}");
    // U4: the safe choice has focus; Enter on it acts on nothing.
    await waitFor(() => {
      expect(nameOf(document.activeElement)).toBe(format("stop.keepGoing"));
    });
    await u.keyboard("{Enter}");
    expect(fake.sent).toHaveLength(2);

    await tabTo(u, format("label.endSessionMenu"));
    await u.keyboard("{Enter}");
    await tabTo(u, format("action.stop"));
    await u.keyboard("{Enter}");
    await waitFor(() => {
      expect(fake.sent.map((m) => m.type)).toEqual(["session.pause", "session.resume", "session.stop"]);
    });
  });

  it("Escape leaves the End session confirm without acting, and returns focus", async () => {
    const fake = installChrome({ value: snapshot({ state: "PAUSED", pausedAt: NOW }) });
    renderPanel();
    const u = user();
    await screen.findByText(format("panel.monitoring"));
    await tabTo(u, format("label.endSessionMenu"));
    await u.keyboard("{Enter}");
    await screen.findByText(format("stop.confirm"));
    await u.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByText(format("stop.confirm"))).toBeNull();
    });
    expect(nameOf(document.activeElement)).toBe(format("label.endSessionMenu"));
    expect(fake.sent).toHaveLength(0);
  });

  it("Escape closes the break chooser and the More options disclosure, and acts on nothing", async () => {
    const fake = installChrome({ value: snapshot({}) });
    renderPanel();
    const u = user();
    await screen.findByText(format("panel.monitoring"));

    await tabTo(u, format("action.break"));
    await u.keyboard("{Enter}");
    await screen.findByText(format("label.breakLength"));
    await u.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByText(format("label.breakLength"))).toBeNull();
    });
    expect(nameOf(document.activeElement)).toBe(format("action.break"));

    await tabTo(u, format("label.more"));
    await u.keyboard("{Enter}");
    await waitFor(() => {
      expect(screen.getByRole("button", { name: format("label.more") }).getAttribute("aria-expanded")).toBe("true");
    });
    await u.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.getByRole("button", { name: format("label.more") }).getAttribute("aria-expanded")).toBe("false");
    });
    expect(nameOf(document.activeElement)).toBe(format("label.more"));
    expect(fake.sent).toHaveLength(0);
  });

  it("dismisses the recovery card by keyboard, sends nothing, and keeps focus in the panel", async () => {
    const fake = installChrome({ value: snapshot({ status: "recovering", nextStep: "Open the outline" }) });
    const view = renderPanel();
    const u = user();
    await screen.findByText(format("panel.monitoring"));
    await tabTo(u, format("label.dismiss"));
    await u.keyboard("{Enter}");
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: format("label.dismiss") })).toBeNull();
    });
    // m7: the card is a reminder, not a command — nothing is sent either way.
    expect(fake.sent).toHaveLength(0);
    // Dismiss removed the control that had focus, so focus goes to the heading, not to <body>.
    expect(document.activeElement).toBe(view.container.querySelector("h1"));
    // From there the panel's own controls are still one Tab away.
    await tabTo(u, format("action.break"));
  });

  it("Escape leaves the add-time chooser on the break and continue views alone", async () => {
    const fake = installChrome({
      value: snapshot({ state: "PAUSED", awaitingContinue: true, awaySince: NOW - 12 * MIN }),
    });
    renderPanel();
    const u = user();
    await screen.findByText(format("panel.monitoring"));
    await tabTo(u, format("label.changeLength"));
    await u.keyboard("{Enter}");
    await screen.findByRole("button", { name: format("label.addTime", { minutes: 30 }) });
    await u.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: format("label.addTime", { minutes: 30 }) })).toBeNull();
    });
    expect(fake.sent).toHaveLength(0);
  });
});
