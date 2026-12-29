// @vitest-environment jsdom
/**
 * PANEL_SPEC §5 test 5 (AC-30): axe over each view reports no WCAG 2.2 AA violations.
 * This is the automated half; the VoiceOver pass stays an owner check (UX-4).
 */
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { format } from "../../../src/core/messages";
import { installChrome, MIN, NOW, renderPanel, snapshot, uninstallChrome } from "./helpers";

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  uninstallChrome();
  vi.useRealTimers();
});

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/**
 * The one check axe is allowed to return as `incomplete`.
 *
 * `color-contrast` needs a rendered canvas to sample pixels from, and jsdom has none, so axe
 * cannot decide it here and says so. Letting the whole `incomplete` list pass unread would hide
 * every other "axe could not tell" — a check nobody looked at reads exactly like a check that
 * passed. Contrast itself is not left unchecked: contrast.test.ts computes every pair from the
 * hex values in pages.css, which is deterministic and needs no renderer (M4).
 */
const UNDECIDABLE_HERE = "color-contrast";

/** Violations, plus any check axe could not decide that is not the one listed above. */
async function check(container: Element): Promise<string[]> {
  const result = await axe.run(container, { runOnly: { type: "tag", values: TAGS } });
  return [
    ...result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(" | ")}`),
    ...result.incomplete
      .filter((v) => v.id !== UNDECIDABLE_HERE)
      .map((v) => `incomplete ${v.id}: ${v.nodes.map((n) => n.html).join(" | ")}`),
  ];
}

describe("axe over every view (AC-30)", () => {
  it.each([
    ["loading", snapshot(null), false],
    ["empty", snapshot(null), true],
    ["active", snapshot({}), true],
    ["active while unsure", snapshot({ status: "unsure" }), true],
    ["active while drifted", snapshot({ status: "drifted" }), true],
    ["recovering", snapshot({ status: "recovering", nextStep: "Open the outline" }), true],
    ["muted", snapshot({ mutedUntil: NOW + 60 * MIN }), true],
    ["paused", snapshot({ state: "PAUSED", pausedAt: NOW }), true],
    ["continue", snapshot({ state: "PAUSED", awaitingContinue: true, awaySince: NOW - 12 * MIN }), true],
    ["break", snapshot({ state: "ON_BREAK", breakEndsAt: NOW + 5 * MIN }), true],
  ])("reports no violations for the %s view", async (_name, value, settle) => {
    installChrome({ value });
    const view = renderPanel();
    if (settle) await screen.findAllByRole("button");
    expect(await check(view.container)).toEqual([]);
  });

  it("leaves nothing but colour contrast undecided, and never reports it as a violation", async () => {
    installChrome({ value: snapshot({}) });
    const view = renderPanel();
    await screen.findAllByRole("button");
    const result = await axe.run(view.container, { runOnly: { type: "tag", values: TAGS } });
    expect(result.incomplete.map((v) => v.id).filter((id) => id !== UNDECIDABLE_HERE)).toEqual([]);
    expect(result.violations.map((v) => v.id)).not.toContain(UNDECIDABLE_HERE);
  });

  it("reports no violations for the unavailable view", async () => {
    installChrome({ getRejects: true });
    const view = renderPanel();
    await screen.findByText(format("panel.unavailable"));
    expect(await check(view.container)).toEqual([]);
  });

  it("reports no violations for the confirm form, warnings and all", async () => {
    installChrome({
      value: snapshot(null),
      reply: ({ id }) => ({
        id,
        ok: true,
        data: {
          draft: {
            taskLabel: "Write the report",
            objective: "Draft the introduction",
            allowedHosts: ["docs.google.com", "drive.google.com"],
            keywords: ["report"],
            plannedMin: 60,
            mode: "gentle",
          },
          warnings: [{ code: "duration_defaulted" }, { code: "site_sensitive_skipped" }],
        },
      }),
    });
    const view = renderPanel();
    const u = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    await u.click(await screen.findByRole("button", { name: format("label.setUp") }));
    await screen.findByText(format("confirm.help"));
    expect(await check(view.container)).toEqual([]);
    await u.click(screen.getByRole("button", { name: format("label.moreDetails") }));
    expect(await check(view.container)).toEqual([]);
  });

  it("reports no violations for the inline confirm and the choosers", async () => {
    installChrome({ value: snapshot({}) });
    const view = renderPanel();
    const u = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    await screen.findByText(format("panel.monitoring"));

    await u.click(screen.getByRole("button", { name: format("action.break") }));
    await screen.findByText(format("label.breakLength"));
    expect(await check(view.container)).toEqual([]);
    await u.click(screen.getByRole("button", { name: format("label.cancel") }));

    await u.click(screen.getByRole("button", { name: format("label.more") }));
    expect(await check(view.container)).toEqual([]);
    await u.click(screen.getByRole("button", { name: format("label.endSessionMenu") }));
    await screen.findByText(format("stop.confirm"));
    expect(await check(view.container)).toEqual([]);
  });
});
