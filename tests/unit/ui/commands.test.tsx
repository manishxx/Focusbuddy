// @vitest-environment jsdom
/**
 * PANEL_SPEC §5 test 6: each control sends exactly one command, with the right type and
 * payload, and a refused command leaves the rendered state equal to the snapshot's (§1, §2.2).
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { format } from "../../../src/core/messages";
import { SetUp } from "../../../src/ui/sidepanel/SetUp";
import { CommandError, send } from "../../../src/ui/shared/client";
import { formatClock } from "../../../src/ui/shared/minutes";
import { installChrome, MIN, NOW, renderPanel, snapshot, uninstallChrome, type FakeChrome } from "./helpers";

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

const DRAFT = {
  taskLabel: "Write the report",
  objective: "Draft the introduction",
  allowedHosts: ["docs.google.com"],
  keywords: ["report"],
  plannedMin: 60,
  mode: "gentle" as const,
};

/** Renders a live session and waits for the session view. */
async function session(patch: Parameters<typeof snapshot>[0], refuse = false): Promise<FakeChrome> {
  const fake = installChrome({
    value: snapshot(patch),
    reply: ({ id }) => (refuse ? { id, ok: false, error: "invalid_state" } : { id, ok: true }),
  });
  renderPanel();
  await screen.findByText(format("panel.monitoring"));
  return fake;
}

describe("the envelope (§2.2)", () => {
  it("is exactly {v, id, type, payload} with a fresh id", async () => {
    const fake = installChrome({ reply: ({ id }) => ({ id, ok: true, data: { sessionId: "x" } }) });
    const data = await send("session.extend", { minutes: 15 });
    expect(data).toEqual({ sessionId: "x" });
    await send("session.pause", {});
    expect(Object.keys(fake.sent[0] ?? {}).sort()).toEqual(["id", "payload", "type", "v"]);
    expect(fake.sent[0]?.v).toBe(1);
    expect(fake.sent[0]?.id).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(fake.sent[0]?.id).not.toBe(fake.sent[1]?.id);
  });

  it("rejects with the reply's error code", async () => {
    installChrome({ reply: ({ id }) => ({ id, ok: false, error: "invalid_state", data: { activeSessionId: "a" } }) });
    await expect(send("session.start", { draft: DRAFT })).rejects.toBeInstanceOf(CommandError);
    await send("session.pause", {}).catch((error: unknown) => {
      expect(error).toBeInstanceOf(CommandError);
      expect((error as CommandError).code).toBe("invalid_state");
      expect((error as CommandError).data).toEqual({ activeSessionId: "a" });
    });
  });

  it("rejects with `internal` for an unknown code, a reply that is not a reply, or no receiver", async () => {
    installChrome({ reply: ({ id }) => ({ id, ok: false, error: "made_up" }) });
    await expect(send("session.pause", {})).rejects.toMatchObject({ code: "internal" });
    installChrome({ reply: () => "not a reply" });
    await expect(send("session.pause", {})).rejects.toMatchObject({ code: "internal" });
    Object.defineProperty(globalThis, "chrome", {
      value: {
        runtime: {
          sendMessage: () => Promise.reject(new Error("no receiving end")),
        },
      },
      configurable: true,
      writable: true,
    });
    await expect(send("session.pause", {})).rejects.toMatchObject({ code: "internal" });
  });
});

describe("the active view's controls (§4.2)", () => {
  it("Pause sends exactly one session.pause with an empty payload", async () => {
    const fake = await session({});
    await user().click(screen.getByRole("button", { name: format("label.pauseSession") }));
    await waitFor(() => {
      expect(fake.sent).toHaveLength(1);
    });
    expect(fake.sent[0]).toMatchObject({ type: "session.pause", payload: {} });
  });

  it("Take a break opens the chooser and then sends break.start with the minutes chosen", async () => {
    const fake = await session({});
    const u = user();
    await u.click(screen.getByRole("button", { name: format("action.break") }));
    expect(fake.sent).toHaveLength(0);
    await u.click(screen.getByRole("button", { name: format("label.minutes", { minutes: 10 }) }));
    await waitFor(() => {
      expect(fake.sent).toHaveLength(1);
    });
    expect(fake.sent[0]).toMatchObject({ type: "break.start", payload: { minutes: 10 } });
  });

  it("the break chooser takes a typed length and warns when the session ends first", async () => {
    const fake = await session({ endsAt: NOW + 7 * MIN });
    const u = user();
    await u.click(screen.getByRole("button", { name: format("action.break") }));
    expect(screen.getByText(/./, { selector: "fieldset p.fb-muted" })).toBeTruthy();
    await u.type(screen.getByLabelText(format("label.otherMinutes", { min: 1, max: 60 })), "4");
    await u.click(screen.getByRole("button", { name: format("label.startBreak") }));
    await waitFor(() => {
      expect(fake.sent).toHaveLength(1);
    });
    expect(fake.sent[0]).toMatchObject({ type: "break.start", payload: { minutes: 4 } });
  });

  it("More options sends session.extend {minutes: 15}", async () => {
    const fake = await session({});
    const u = user();
    await u.click(screen.getByRole("button", { name: format("label.more") }));
    await u.click(screen.getByRole("button", { name: format("label.addTime", { minutes: 15 }) }));
    await waitFor(() => {
      expect(fake.sent).toHaveLength(1);
    });
    expect(fake.sent[0]).toMatchObject({ type: "session.extend", payload: { minutes: 15 } });
  });

  it("offers the not-implemented commands as reachable aria-disabled items, with their reason", async () => {
    const fake = await session({});
    const u = user();
    await u.click(screen.getByRole("button", { name: format("label.more") }));
    // Day 15 implemented Mute, so "View what's recorded" is the one left in this menu.
    for (const label of [format("label.viewRecorded")]) {
      const item = screen.getByRole("button", { name: label });
      // M3: `aria-disabled`, not `disabled`, so Tab still reaches it and the reason is read
      // out with it. A `disabled` button is skipped and announces nothing at all.
      expect(item.getAttribute("aria-disabled")).toBe("true");
      expect(item).toHaveProperty("disabled", false);
      expect(item.hasAttribute("tabindex")).toBe(false);
      item.focus();
      expect(document.activeElement).toBe(item);
      // Reachable, but it still does nothing.
      await u.click(item);
    }
    expect(screen.getAllByText(format("panel.notYet")).length).toBe(1);
    expect(fake.sent).toHaveLength(0);
  });

  it("ends the session only after the inline confirm, and Keep going acts on nothing", async () => {
    const fake = await session({});
    const u = user();
    await u.click(screen.getByRole("button", { name: format("label.more") }));
    await u.click(screen.getByRole("button", { name: format("label.endSessionMenu") }));
    expect(screen.getByText(format("stop.confirm"))).toBeTruthy();
    // U4: the safe choice has focus.
    expect(document.activeElement?.textContent).toBe(format("stop.keepGoing"));
    await u.click(screen.getByRole("button", { name: format("stop.keepGoing") }));
    expect(fake.sent).toHaveLength(0);

    await u.click(screen.getByRole("button", { name: format("label.endSessionMenu") }));
    await u.click(screen.getByRole("button", { name: format("action.stop") }));
    await waitFor(() => {
      expect(fake.sent).toHaveLength(1);
    });
    expect(fake.sent[0]).toMatchObject({ type: "session.stop", payload: {} });
  });

  it("saves an inline edit with session.updateNote and never shows an unconfirmed value", async () => {
    const fake = await session({}, true);
    const u = user();
    await u.click(screen.getByRole("button", { name: /Draft the introduction/ }));
    const field = screen.getByLabelText(format("label.goal"));
    await u.clear(field);
    await u.type(field, "Finish the intro{Enter}");
    // M5: the moment the input closes, the field is already back to the snapshot's value —
    // not after the refusal arrives. There is no window in which the panel shows a value the
    // engine has not accepted, so this assertion runs before the reply is awaited.
    expect(screen.getByRole("button", { name: /Draft the introduction/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Finish the intro/ })).toBeNull();
    await waitFor(() => {
      expect(fake.sent).toHaveLength(1);
    });
    expect(fake.sent[0]).toMatchObject({ type: "session.updateNote", payload: { objective: "Finish the intro" } });
    // §4.7 next to the control, and the value still the snapshot's.
    await screen.findByText(format("panel.commandFailed"));
    expect(screen.getByRole("button", { name: /Draft the introduction/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Finish the intro/ })).toBeNull();
  });

  it("shows the snapshot's value, not the typed one, when a save is accepted but nothing is published", async () => {
    const fake = await session({});
    const u = user();
    await u.click(screen.getByRole("button", { name: /Draft the introduction/ }));
    await u.type(screen.getByLabelText(format("label.goal")), " now{Enter}");
    await waitFor(() => {
      expect(fake.sent).toHaveLength(1);
    });
    // Accepted, but the panel waits for the snapshot to say so (§1, §2.2).
    expect(screen.getByRole("button", { name: /Draft the introduction$/ })).toBeTruthy();
    fake.publish(snapshot({ objective: "Draft the introduction now" }));
    await screen.findByRole("button", { name: /Draft the introduction now/ });
  });

  it("reverts an inline edit on Escape without sending anything", async () => {
    const fake = await session({});
    const u = user();
    await u.click(screen.getByRole("button", { name: /Draft the introduction/ }));
    await u.type(screen.getByLabelText(format("label.goal")), " and more{Escape}");
    expect(fake.sent).toHaveLength(0);
    expect(screen.getByRole("button", { name: /Draft the introduction/ })).toBeTruthy();
  });

  it("sends nothing when an inline edit is left unchanged", async () => {
    const fake = await session({});
    const u = user();
    await u.click(screen.getByRole("button", { name: /Draft the introduction/ }));
    await u.keyboard("{Enter}");
    expect(fake.sent).toHaveLength(0);
  });
});

describe("the other session views", () => {
  it("Resume sends one session.resume", async () => {
    const fake = await session({ state: "PAUSED", pausedAt: NOW });
    await user().click(screen.getByRole("button", { name: format("label.resumeSession") }));
    await waitFor(() => {
      expect(fake.sent).toHaveLength(1);
    });
    expect(fake.sent[0]).toMatchObject({ type: "session.resume", payload: {} });
  });

  it("the Add time chooser sends session.extend and reports a capped end", async () => {
    const fake = installChrome({
      value: snapshot({ state: "PAUSED", pausedAt: NOW }),
      reply: ({ id }) => ({ id, ok: true, data: { cappedAt: NOW + 60 * MIN } }),
    });
    renderPanel();
    await screen.findByText(format("panel.monitoring"));
    const u = user();
    await u.click(screen.getByRole("button", { name: format("label.addTime", { minutes: 15 }) }));
    await u.click(screen.getByRole("button", { name: format("label.addTime", { minutes: 60 }) }));
    await waitFor(() => {
      expect(fake.sent).toHaveLength(1);
    });
    expect(fake.sent[0]).toMatchObject({ type: "session.extend", payload: { minutes: 60 } });
    await screen.findByText(format("extend.capped", { time: formatClock(NOW + 60 * MIN) }));
  });

  it("Continue session sends one session.continue", async () => {
    const fake = await session({ state: "PAUSED", awaitingContinue: true, awaySince: NOW - 12 * MIN });
    await user().click(screen.getByRole("button", { name: format("continue.confirm") }));
    await waitFor(() => {
      expect(fake.sent).toHaveLength(1);
    });
    expect(fake.sent[0]).toMatchObject({ type: "session.continue", payload: {} });
  });

  it("the break view ends and extends the break", async () => {
    const fake = await session({ state: "ON_BREAK", breakEndsAt: NOW + 5 * MIN });
    const u = user();
    await u.click(screen.getByRole("button", { name: format("label.endBreak") }));
    await waitFor(() => {
      expect(fake.sent).toHaveLength(1);
    });
    await u.click(screen.getByRole("button", { name: format("label.plus5") }));
    await waitFor(() => {
      expect(fake.sent).toHaveLength(2);
    });
    expect(fake.sent[0]).toMatchObject({ type: "break.end", payload: {} });
    expect(fake.sent[1]).toMatchObject({ type: "break.extend", payload: { minutes: 5 } });
  });

  it("a refused command leaves the view exactly as the snapshot describes it", async () => {
    const fake = await session({}, true);
    await user().click(screen.getByRole("button", { name: format("label.pauseSession") }));
    await screen.findByText(format("panel.commandFailed"));
    // Still the active view: nothing optimistic, no code and no retry on screen.
    expect(screen.getByRole("button", { name: format("label.pauseSession") })).toBeTruthy();
    expect(screen.queryByRole("button", { name: format("label.resumeSession") })).toBeNull();
    expect(screen.queryByText("invalid_state")).toBeNull();
    expect(fake.sent).toHaveLength(1);
  });

  it("clears the failure note on the next snapshot", async () => {
    const fake = await session({}, true);
    await user().click(screen.getByRole("button", { name: format("label.pauseSession") }));
    await screen.findByText(format("panel.commandFailed"));
    fake.publish(snapshot({ objective: "Draft the introduction again" }));
    await waitFor(() => {
      expect(screen.queryByText(format("panel.commandFailed"))).toBeNull();
    });
  });
});

describe("creating a session (§4.1)", () => {
  const reply = (ok: boolean) =>
    installChrome({
      value: snapshot(null),
      reply: ({ id, type }) => {
        if (type === "parse.intent") {
          return { id, ok: true, data: { draft: DRAFT, warnings: [{ code: "duration_defaulted" }] } };
        }
        if (type === "session.start" && !ok) return { id, ok: false, error: "invalid_state" };
        return { id, ok: true, data: { sessionId: "s1" } };
      },
    });

  it("sends parse.intent with the typed text, then session.start with the draft", async () => {
    const fake = reply(true);
    renderPanel();
    const u = user();
    const field = await screen.findByLabelText(format("panel.empty.label"));
    await u.type(field, "write the report for an hour");
    await u.click(screen.getByRole("button", { name: format("label.setUp") }));
    await screen.findByText(format("confirm.help"));
    expect(fake.sent[0]).toMatchObject({ type: "parse.intent", payload: { text: "write the report for an hour" } });

    // FR-T2: only parser output is pre-filled, and the warning sits by its own field.
    expect(screen.getByLabelText(format("label.task"))).toHaveProperty("value", DRAFT.taskLabel);
    expect(screen.getByText(format("parse.durationDefaulted"))).toBeTruthy();

    await u.click(screen.getByRole("button", { name: format("label.start") }));
    await waitFor(() => {
      expect(fake.sent).toHaveLength(2);
    });
    expect(fake.sent[1]).toMatchObject({ type: "session.start", payload: { draft: DRAFT } });
    expect(Object.hasOwn((fake.sent[1]?.payload as { draft: object }).draft, "nextStep")).toBe(false);
  });

  it("keeps the typed text when Back is pressed (3.3.7)", async () => {
    reply(true);
    renderPanel();
    const u = user();
    await u.type(await screen.findByLabelText(format("panel.empty.label")), "write the report");
    await u.click(screen.getByRole("button", { name: format("label.setUp") }));
    await screen.findByText(format("confirm.help"));
    await u.click(screen.getByRole("button", { name: format("label.back") }));
    const field = await screen.findByLabelText(format("panel.empty.label"));
    expect(field).toHaveProperty("value", "write the report");
    // Back unmounted the button that was pressed: focus is in the field, not on <body>.
    expect(document.activeElement).toBe(field);
  });

  it("shows §4.7 and stays on step 1 when parse.intent is refused", async () => {
    const fake = installChrome({
      value: snapshot(null),
      reply: ({ id }) => ({ id, ok: false, error: "storage_error" }),
    });
    renderPanel();
    const u = user();
    await u.type(await screen.findByLabelText(format("panel.empty.label")), "hello");
    await u.click(screen.getByRole("button", { name: format("label.setUp") }));
    await screen.findByText(format("panel.commandFailed"));
    expect(screen.getByLabelText(format("panel.empty.label"))).toBeTruthy();
    expect(fake.sent).toHaveLength(1);
  });

  it("stays on step 1 when the reply is not a draft", async () => {
    installChrome({ value: snapshot(null), reply: ({ id }) => ({ id, ok: true, data: { draft: {} } }) });
    renderPanel();
    const u = user();
    await u.click(await screen.findByRole("button", { name: format("label.setUp") }));
    await waitFor(() => {
      expect(screen.getByLabelText(format("panel.empty.label"))).toBeTruthy();
    });
    expect(screen.queryByText(format("confirm.help"))).toBeNull();
  });

  /** Takes the form to the conflict card: set up, then press Start against a refusal. */
  async function toConflict(u: ReturnType<typeof user>): Promise<void> {
    await u.click(await screen.findByRole("button", { name: format("label.setUp") }));
    await screen.findByText(format("confirm.help"));
    await u.click(screen.getByRole("button", { name: format("label.start") }));
    await screen.findByRole("button", { name: format("session.keepCurrent") });
  }

  it("offers Keep current session, focused, when a session is already running (AC-29)", async () => {
    const fake = reply(false);
    renderPanel();
    const u = user();
    await toConflict(u);
    // M2 / U4: the safe choice is not merely present, it has focus.
    expect(document.activeElement?.textContent).toBe(format("session.keepCurrent"));
    // The command did not fail, it was refused, so §4.7 has no business being here.
    expect(screen.getByText(format("session.alreadyActive.generic"))).toBeTruthy();
    expect(screen.queryByText(format("panel.commandFailed"))).toBeNull();
    await u.click(screen.getByRole("button", { name: format("session.replace") }));
    await waitFor(() => {
      expect(fake.sent.map((m) => m.type)).toEqual(["parse.intent", "session.start", "session.stop", "session.start"]);
    });
  });

  it("Keep current session goes back with nothing sent, and Escape does the same (AC-29)", async () => {
    const fake = reply(false);
    renderPanel();
    const u = user();
    await toConflict(u);
    await u.click(screen.getByRole("button", { name: format("session.keepCurrent") }));
    await screen.findByLabelText(format("panel.empty.label"));
    expect(fake.sent.map((m) => m.type)).toEqual(["parse.intent", "session.start"]);

    await toConflict(u);
    await u.keyboard("{Escape}");
    await screen.findByLabelText(format("panel.empty.label"));
    expect(fake.sent.map((m) => m.type)).toEqual(["parse.intent", "session.start", "parse.intent", "session.start"]);
  });

  it("C1: says what happened when the stop succeeds and the start is then refused", async () => {
    const fake = reply(false);
    renderPanel();
    const u = user();
    await toConflict(u);
    await u.click(screen.getByRole("button", { name: format("session.replace") }));

    // Back on the confirm form, with the draft intact and one more press available.
    await screen.findByText(format("panel.previousEnded"));
    // The card took the focused button with it, so focus is on the form's heading, not on
    // <body> (the same rule as M1).
    expect(document.activeElement?.textContent).toBe(format("confirm.title"));
    expect(screen.queryByRole("button", { name: format("session.keepCurrent") })).toBeNull();
    expect(screen.getByText(format("confirm.help"))).toBeTruthy();
    expect(screen.getByLabelText(format("label.task"))).toHaveProperty("value", DRAFT.taskLabel);
    // Not §4.7: something did change, so "nothing changed" would be a lie.
    expect(screen.queryByText(format("panel.commandFailed"))).toBeNull();

    // Pressing Start again sends the same draft and clears the notice while it is in flight.
    await u.click(screen.getByRole("button", { name: format("label.start") }));
    await waitFor(() => {
      expect(fake.sent.map((m) => m.type)).toEqual([
        "parse.intent",
        "session.start",
        "session.stop",
        "session.start",
        "session.start",
      ]);
    });
    expect(fake.sent[4]?.payload).toEqual(fake.sent[1]?.payload);
  });

  it("C1: a refused stop keeps the card up and shows §4.7, because nothing changed", async () => {
    const fake = installChrome({
      value: snapshot(null),
      reply: ({ id, type }) =>
        type === "parse.intent"
          ? { id, ok: true, data: { draft: DRAFT, warnings: [] } }
          : { id, ok: false, error: "invalid_state" },
    });
    renderPanel();
    const u = user();
    await toConflict(u);
    await u.click(screen.getByRole("button", { name: format("session.replace") }));
    await screen.findByText(format("panel.commandFailed"));
    // The session the user chose to keep is still running, and the card still asks about it.
    expect(screen.getByRole("button", { name: format("session.keepCurrent") })).toBeTruthy();
    expect(screen.queryByText(format("panel.previousEnded"))).toBeNull();
    await waitFor(() => {
      expect(fake.sent.map((m) => m.type)).toEqual(["parse.intent", "session.start", "session.stop"]);
    });
  });

  it("names the running session when its label is obtainable", async () => {
    installChrome({
      reply: ({ id, type }) =>
        type === "parse.intent"
          ? { id, ok: true, data: { draft: DRAFT, warnings: [] } }
          : { id, ok: false, error: "invalid_state" },
    });
    render(<SetUp activeTaskLabel="Read the brief" />);
    const u = user();
    await u.click(await screen.findByRole("button", { name: format("label.setUp") }));
    await screen.findByText(format("confirm.help"));
    await u.click(screen.getByRole("button", { name: format("label.start") }));
    expect(await screen.findByText(format("session.alreadyActive", { task: "Read the brief" }))).toBeTruthy();
    expect(screen.queryByText(format("session.alreadyActive.generic"))).toBeNull();
  });

  it("edits every field of the confirm form before starting", async () => {
    const fake = reply(true);
    renderPanel();
    const u = user();
    await u.click(await screen.findByRole("button", { name: format("label.setUp") }));
    await screen.findByText(format("confirm.help"));

    await u.clear(screen.getByLabelText(format("label.task")));
    await u.type(screen.getByLabelText(format("label.task")), "Budget");
    await u.clear(screen.getByLabelText(format("label.goal")));
    await u.type(screen.getByLabelText(format("label.goal")), "Send it");
    await u.clear(screen.getByLabelText(format("label.length")));
    await u.type(screen.getByLabelText(format("label.length")), "45");
    await u.click(screen.getByRole("radio", { name: format("label.minutes", { minutes: 90 }) }));
    await u.click(screen.getByRole("button", { name: `${format("label.remove")} docs.google.com` }));
    await u.type(screen.getByLabelText(format("label.addSite")), "Sheets.Example.com");
    await u.click(screen.getByRole("button", { name: format("label.add") }));
    await u.click(screen.getByRole("button", { name: format("label.moreDetails") }));
    await u.clear(screen.getByLabelText(format("label.keywords")));
    await u.type(screen.getByLabelText(format("label.keywords")), "budget, q3");
    await u.click(screen.getByRole("radio", { name: format("label.modeStrict") }));
    await u.type(screen.getByLabelText(format("label.nextStep")), "Open the sheet");
    await u.click(screen.getByRole("button", { name: format("label.start") }));

    await waitFor(() => {
      expect(fake.sent).toHaveLength(2);
    });
    expect(fake.sent[1]?.payload).toEqual({
      draft: {
        taskLabel: "Budget",
        objective: "Send it",
        allowedHosts: ["sheets.example.com"],
        keywords: ["budget", "q3"],
        plannedMin: 90,
        nextStep: "Open the sheet",
        mode: "strict",
      },
    });
  });
});
