// @vitest-environment jsdom
/**
 * The panel while a check-in is waiting (FR-I5, ALERT_SPEC §7.6, UX_GUIDELINES §4 F4),
 * and the notices the panel had never rendered before Day 15.
 *
 * Everything here is driven from a snapshot, because that is all the panel ever reads:
 * if the engine publishes it, the panel shows it, and if it does not, the panel must not
 * invent it.
 */
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { format } from "../../../src/core/messages";
import { installChrome, NOW, renderPanel, snapshot, uninstallChrome, type FakeChrome } from "./helpers";

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  uninstallChrome();
  vi.useRealTimers();
});

const user = () => userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });

const CHECK_IN = { interventionId: "iv-1", level: 1 as const };

async function panel(
  patch: Parameters<typeof snapshot>[0],
  extra: Parameters<typeof snapshot>[1] = {},
): Promise<FakeChrome> {
  const fake = installChrome({ value: snapshot(patch, extra), reply: ({ id }) => ({ id, ok: true }) });
  renderPanel();
  await screen.findByText(format("panel.monitoring"));
  return fake;
}

const nameOf = (el: Element | null): string =>
  el === null ? "" : (el.getAttribute("aria-label") ?? el.textContent ?? "");

describe("the waiting check-in (FR-I5)", () => {
  it("offers the whole action set, in words from the bank", async () => {
    await panel({ status: "drifted", checkIn: CHECK_IN });
    expect(screen.getByText(format("panel.checkIn", { task: "Write the report" }))).toBeTruthy();
    for (const label of [
      format("action.back"),
      format("action.relevant"),
      format("action.break"),
      format("action.mute"),
      format("label.endSessionMenu"),
    ]) {
      expect(screen.getAllByRole("button", { name: label }).length).toBeGreaterThan(0);
    }
    // U1: the status row says a check-in is waiting, and says it to a screen reader.
    expect(screen.getAllByText(format("status.drifted")).length).toBeGreaterThan(1);
  });

  it("shows none of it while the session is on task", async () => {
    await panel({ status: "on_task" });
    expect(screen.queryByText(format("panel.checkIn", { task: "Write the report" }))).toBeNull();
    expect(screen.queryByRole("button", { name: format("action.back") })).toBeNull();
  });

  it("sends exactly one `intervention.respond` for Back to task, naming the check-in", async () => {
    const fake = await panel({ status: "drifted", checkIn: CHECK_IN });
    await user().click(screen.getByRole("button", { name: format("action.back") }));
    await waitFor(() => {
      expect(fake.sent).toHaveLength(1);
    });
    expect(fake.sent[0]).toMatchObject({
      type: "intervention.respond",
      payload: { interventionId: "iv-1", response: "back" },
    });
  });

  it("is reachable and operable by keyboard alone", async () => {
    document.body.style.pointerEvents = "none";
    try {
      const fake = await panel({ status: "drifted", checkIn: CHECK_IN });
      const u = user();
      for (let i = 0; i < 60 && nameOf(document.activeElement).trim() !== format("action.back"); i += 1) await u.tab();
      expect(nameOf(document.activeElement).trim()).toBe(format("action.back"));
      await u.keyboard("{Enter}");
      await waitFor(() => {
        expect(fake.sent).toHaveLength(1);
      });
    } finally {
      document.body.style.pointerEvents = "";
    }
  });

  it("without an id to name, Back to task still goes back, through `recovery.focusLastTab`", async () => {
    // The worker restarted: the snapshot still says a check-in is waiting, but the id a
    // response would name is gone. Going back to the task is navigation and needs no id,
    // so the action stays live; only the response-recording is skipped, because the
    // intervention it would be recorded against was dropped uncounted (D-069).
    const fake = await panel({ status: "drifted" });
    const back = screen.getByRole("button", { name: format("action.back") });
    expect(back.getAttribute("aria-disabled")).toBeNull();
    await user().click(back);
    await waitFor(() => {
      expect(fake.sent).toHaveLength(1);
    });
    expect(fake.sent[0]).toMatchObject({ type: "recovery.focusLastTab", payload: {} });
  });

  it("says plainly when there is no tab to go back to, and changes nothing", async () => {
    const fake = installChrome({
      value: snapshot({ status: "drifted" }),
      reply: ({ id }) => ({ id, ok: false, error: "not_found" }),
    });
    renderPanel();
    await screen.findByText(format("panel.monitoring"));
    await user().click(screen.getByRole("button", { name: format("action.back") }));
    await waitFor(() => {
      expect(screen.getAllByText(format("panel.commandFailed")).length).toBeGreaterThan(0);
    });
    expect(fake.sent).toHaveLength(1);
  });

  it("This is relevant stays aria-disabled: the command behind it does not exist yet", async () => {
    const fake = await panel({ status: "drifted", checkIn: CHECK_IN });
    const relevant = screen.getByRole("button", { name: format("action.relevant") });
    expect(relevant.getAttribute("aria-disabled")).toBe("true");
    expect(relevant).toHaveProperty("disabled", false);
    await user().click(relevant);
    expect(fake.sent).toHaveLength(0);
  });

  it("Mute sends `mute.set`, and a muted session can be unmuted", async () => {
    const fake = await panel({ status: "drifted", checkIn: CHECK_IN });
    await user().click(screen.getAllByRole("button", { name: format("action.mute") })[0] as Element);
    await waitFor(() => {
      expect(fake.sent).toHaveLength(1);
    });
    expect(fake.sent[0]).toMatchObject({ type: "mute.set", payload: { minutes: 15 } });
    cleanup();
    uninstallChrome();
    const muted = await panel({ mutedUntil: NOW + 900_000 });
    await user().click(screen.getByRole("button", { name: format("mute.unmute") }));
    await waitFor(() => {
      expect(muted.sent).toHaveLength(1);
    });
    expect(muted.sent[0]).toMatchObject({ type: "mute.set", payload: { minutes: 0 } });
  });

  it("Take a break opens the break chooser rather than guessing a length", async () => {
    await panel({ status: "drifted", checkIn: CHECK_IN });
    await user().click(screen.getAllByRole("button", { name: format("action.break") })[0] as Element);
    expect(screen.getByText(format("label.breakLength"))).toBeTruthy();
  });

  it("End session still asks first (U4)", async () => {
    const fake = await panel({ status: "drifted", checkIn: CHECK_IN });
    await user().click(screen.getAllByRole("button", { name: format("label.endSessionMenu") })[0] as Element);
    expect(screen.getByText(format("stop.confirm"))).toBeTruthy();
    expect(fake.sent).toHaveLength(0);
  });
});

describe("the notices with no session at all", () => {
  it("are shown on the set-up surface, which is the only one there is", async () => {
    installChrome({ value: snapshot(null, { notices: [{ code: "safe_mode", at: NOW }] }) });
    renderPanel();
    await screen.findByText(format("panel.empty.title"));
    // Without this the one user who most needs telling — storage is in safe mode, so the
    // session they are about to start cannot be saved — is told nothing at all.
    expect(screen.getByText(format("notice.safe_mode"))).toBeTruthy();
  });

  it("are not invented when the snapshot carries none", async () => {
    installChrome({ value: snapshot(null) });
    renderPanel();
    await screen.findByText(format("panel.empty.title"));
    expect(screen.queryByText(format("notice.safe_mode"))).toBeNull();
    expect(document.querySelector(".fb-notices")).toBeNull();
  });
});

describe("the engine's notices reach the user (D-067, FR-I10)", () => {
  it("shows the clamp notice in words, once", async () => {
    await panel({ status: "on_task" }, { notices: [{ code: "alert_channel_unavailable", at: NOW }] });
    expect(screen.getAllByText(format("notice.alert_channel_unavailable"))).toHaveLength(1);
  });

  it("shows why check-ins are only appearing in the panel", async () => {
    await panel(
      { status: "drifted", checkIn: CHECK_IN },
      { notices: [{ code: "notifications_unavailable", at: NOW }] },
    );
    expect(screen.getByText(format("notice.notifications_unavailable"))).toBeTruthy();
  });

  it("shows nothing at all when there is nothing to say", async () => {
    await panel({ status: "on_task" });
    expect(screen.queryByText(format("notice.notifications_unavailable"))).toBeNull();
    expect(screen.queryByText(format("notice.storage_error"))).toBeNull();
  });

  it("announces a notice rather than letting it appear silently", async () => {
    await panel({ status: "on_task" }, { notices: [{ code: "storage_error", at: NOW }] });
    const region = document.querySelector(".fb-notices");
    expect(region?.getAttribute("role")).toBe("status");
    expect(region?.textContent).toContain(format("notice.storage_error"));
  });
});
