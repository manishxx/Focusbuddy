// @vitest-environment jsdom
/**
 * The permission flow on the options page (OVERLAY_SPEC §3, D-078).
 *
 * Real here: that the request is made from inside the click handler with nothing awaited
 * before it, that a refusal leaves `prefs.overlay.enabled` **false**, and that the page
 * says why. What cannot be tested anywhere: Chrome's own permission dialog and whether the
 * gesture is accepted — OVERLAY_SPEC §7.2 is an owner check, and a passing test here is not
 * evidence that the prompt behaves.
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OverlaySettings, readOverlayPrefs } from "../../../src/ui/options/Overlay";

type Sent = { type: string; payload: unknown };

const HOSTS = ["http://*/*", "https://*/*"];

function installChrome(options: { grant?: boolean | "throws"; enabled?: boolean } = {}) {
  const sent: Sent[] = [];
  const asked: string[][] = [];
  const removedFrom: string[][] = [];
  const prefs = { overlay: { enabled: options.enabled ?? false, countdownSec: 5, showTaskLabel: false } };
  const api = {
    runtime: {
      getManifest: () => ({ optional_host_permissions: HOSTS }),
      sendMessage: (message: { id: string; type: string; payload: unknown }) => {
        sent.push({ type: message.type, payload: message.payload });
        if (message.type === "prefs.update") {
          const patch = (message.payload as { patch: { overlay: typeof prefs.overlay } }).patch;
          prefs.overlay = patch.overlay;
        }
        return Promise.resolve({ id: message.id, ok: true, data: { prefs } });
      },
    },
    permissions: {
      request: (what: { origins: string[] }) => {
        asked.push(what.origins);
        if (options.grant === "throws") return Promise.reject(new Error("no gesture"));
        return Promise.resolve(options.grant === true);
      },
      remove: (what: { origins: string[] }) => {
        removedFrom.push(what.origins);
        return Promise.resolve(true);
      },
    },
  };
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: api });
  return { sent, asked, removedFrom, prefs };
}

const enableToggle = () => screen.getByLabelText("Show full-page reminders");

/** No jest-dom matchers in this project, so the DOM properties are read directly. */
const checked = (el: HTMLElement): boolean => el instanceof HTMLInputElement && el.checked;
const disabled = (el: HTMLElement): boolean =>
  (el instanceof HTMLInputElement || el instanceof HTMLSelectElement) && el.disabled;

beforeEach(() => {
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: { randomUUID: () => "11111111-1111-4111-8111-111111111111" },
  });
});

afterEach(cleanup);

describe("turning full-page reminders on", () => {
  it("asks Chrome for the patterns the MANIFEST declares, not patterns written here", async () => {
    const fake = installChrome({ grant: true });
    render(<OverlaySettings />);
    await userEvent.click(await screen.findByLabelText("Show full-page reminders"));
    expect(fake.asked).toEqual([HOSTS]);
  });

  it("stores the preference only after Chrome has granted", async () => {
    const fake = installChrome({ grant: true });
    render(<OverlaySettings />);
    await userEvent.click(await screen.findByLabelText("Show full-page reminders"));
    expect(fake.prefs.overlay.enabled).toBe(true);
    expect(await screen.findByText("Full-page reminders are on.")).toBeTruthy();
  });

  it("D-078: a refused permission leaves the preference FALSE and says why", async () => {
    const fake = installChrome({ grant: false });
    render(<OverlaySettings />);
    await userEvent.click(await screen.findByLabelText("Show full-page reminders"));
    expect(fake.prefs.overlay.enabled).toBe(false);
    // Not one write: an intention the product cannot act on is not stored at all.
    expect(fake.sent.filter((s) => s.type === "prefs.update")).toEqual([]);
    expect(
      await screen.findByText(
        "Chrome didn't give permission, so full-page reminders stay off. Check-ins will use notifications instead.",
      ),
    ).toBeTruthy();
    expect(checked(enableToggle())).toBe(false);
  });

  it("a request that throws stores nothing either", async () => {
    const fake = installChrome({ grant: "throws" });
    render(<OverlaySettings />);
    await userEvent.click(await screen.findByLabelText("Show full-page reminders"));
    expect(fake.sent.filter((s) => s.type === "prefs.update")).toEqual([]);
    expect(fake.prefs.overlay.enabled).toBe(false);
  });

  it("nothing is awaited before the request: it is the handler's first call", async () => {
    const fake = installChrome({ grant: true });
    render(<OverlaySettings />);
    await screen.findByLabelText("Show full-page reminders");
    fake.sent.length = 0;
    await userEvent.click(enableToggle());
    // The permission question comes before any message to the worker. An `await` ahead of
    // it would spend the gesture, and Chrome would refuse the request outright.
    expect(fake.asked).toHaveLength(1);
    expect(fake.sent[0]?.type).toBe("prefs.update");
  });
});

describe("turning them off, and giving the permission back", () => {
  it("turning the toggle off needs no permission question at all", async () => {
    const fake = installChrome({ enabled: true });
    render(<OverlaySettings />);
    await userEvent.click(await screen.findByLabelText("Show full-page reminders"));
    expect(fake.asked).toEqual([]);
    expect(fake.prefs.overlay.enabled).toBe(false);
  });

  it("removing website access turns the preference off with it", async () => {
    const fake = installChrome({ enabled: true });
    render(<OverlaySettings />);
    await userEvent.click(await screen.findByText("Remove website access"));
    expect(fake.removedFrom).toEqual([HOSTS]);
    expect(fake.prefs.overlay.enabled).toBe(false);
    expect(await screen.findByText("Website access removed. Full-page reminders are off.")).toBeTruthy();
  });

  it("offers no revoke control while the reminders are off", async () => {
    installChrome({ enabled: false });
    render(<OverlaySettings />);
    await screen.findByLabelText("Show full-page reminders");
    expect(screen.queryByText("Remove website access")).toBeNull();
  });
});

describe("the countdown and the task label", () => {
  it("offers 5 to 10 seconds and writes the one picked", async () => {
    const fake = installChrome({ enabled: true });
    render(<OverlaySettings />);
    const select = await screen.findByLabelText("Countdown shown on the reminder");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "5 seconds",
      "6 seconds",
      "7 seconds",
      "8 seconds",
      "9 seconds",
      "10 seconds",
    ]);
    await userEvent.selectOptions(select, "8");
    expect(fake.prefs.overlay.countdownSec).toBe(8);
  });

  it("the task label is off until the user asks for it, and says why", async () => {
    const fake = installChrome({ enabled: true });
    render(<OverlaySettings />);
    const toggle = await screen.findByLabelText("Include the task name on the reminder");
    expect(checked(toggle)).toBe(false);
    expect(
      screen.getByText("The site can read anything the reminder shows, so the task name is left off by default."),
    ).toBeTruthy();
    await userEvent.click(toggle);
    expect(fake.prefs.overlay.showTaskLabel).toBe(true);
  });

  it("both are inert while the reminders are off, so neither promises anything", async () => {
    installChrome({ enabled: false });
    render(<OverlaySettings />);
    expect(disabled(await screen.findByLabelText("Countdown shown on the reminder"))).toBe(true);
    expect(disabled(screen.getByLabelText("Include the task name on the reminder"))).toBe(true);
  });
});

describe("reading the reply", () => {
  it("a reply of the wrong shape is no preferences at all, never a default pretending", () => {
    expect(readOverlayPrefs(undefined)).toBeNull();
    expect(readOverlayPrefs({ prefs: {} })).toBeNull();
    expect(
      readOverlayPrefs({ prefs: { overlay: { enabled: "yes", countdownSec: 5, showTaskLabel: false } } }),
    ).toBeNull();
    expect(readOverlayPrefs({ prefs: { overlay: { enabled: true, countdownSec: 99, showTaskLabel: false } } })).toEqual(
      {
        enabled: true,
        // Out of range falls back to the default rather than offering a value the overlay
        // would clamp anyway.
        countdownSec: 5,
        showTaskLabel: false,
      },
    );
  });
});
