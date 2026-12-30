// @vitest-environment jsdom
/**
 * PANEL_SPEC §5 test 2 (the clock): the minutes round correctly at the boundaries, a paused
 * snapshot re-read ten minutes later shows the same minutes, and no timer fires more often
 * than once a minute.
 *
 * It also pins the panel's words to `formatDuration` — the one definition of the ms-to-words
 * rule, in src/core — so the panel and the service worker's notifications, tooltips and
 * badge can never again disagree about the same session.
 */
import { act, cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { format } from "../../../src/core/messages";
import { formatDuration, type SnapshotSession } from "../../../src/core/session";
import {
  formatClock as shellFormatClock,
  formatDuration as shellFormatDuration,
} from "../../../src/shell/engine/format";
import { formatClock, minutesLeft, msLeft, nextTickDelay } from "../../../src/ui/shared/minutes";
import { remainingMsOf } from "../../../src/ui/sidepanel/Session";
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

/** Boundaries the two surfaces used to disagree about, plus an hour and over. */
/**
 * D-066: lets React's effects run and the next minute timer be re-armed, without moving
 * the fake clock. `waitFor` schedules timers of its own, so the count can only be read
 * once it has returned, and only after the re-arm has had a turn.
 */
const settle = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
  });
};

const BOUNDARY_MS = [
  0, 1, 999, 1_000, 59_999, 60_000, 60_001, 90_000, 119_999, 120_000, 3_540_000, 3_599_999, 3_600_000, 3_600_001,
  3_660_000, 7_380_000, 28_800_000,
];

describe("one ms-to-words rule (src/core/session/time.ts)", () => {
  it("is literally the same function the shell formats with", () => {
    expect(shellFormatDuration).toBe(formatDuration);
  });

  it("rounds up, so 1 min shows until the time is really up", () => {
    expect(formatDuration(0)).toBe("0 min");
    expect(formatDuration(1)).toBe("1 min");
    expect(formatDuration(59_999)).toBe("1 min");
    expect(formatDuration(60_000)).toBe("1 min");
    expect(formatDuration(60_001)).toBe("2 min");
    expect(formatDuration(3_600_000)).toBe("1 h");
    expect(formatDuration(7_380_000)).toBe("2 h 3 min");
    expect(formatDuration(-5_000)).toBe("0 min");
  });
});

/**
 * `formatClock` has two homes on purpose: core is deliberately time-zone-free (clock times
 * are the shell's job, see `FxVar`), and having the panel import the shell's copy would
 * create a UI -> shell/engine dependency the project does not have. The only way the two can
 * diverge is somebody changing the `Intl.DateTimeFormat` options in one of them, so this is
 * the guard for exactly that. Instants are built from local components, so the cases really
 * do sit at midnight, noon, a single-digit hour and either side of a minute boundary,
 * whatever time zone the run is in.
 */
describe("the two formatClock copies agree", () => {
  const local = (h: number, m: number, sec = 0, ms = 0) => new Date(2026, 11, 29, h, m, sec, ms).getTime();
  const INSTANTS = [
    local(0, 0),
    local(0, 0, 0, 1),
    local(0, 1),
    local(0, 59),
    local(9, 5),
    local(11, 59, 59, 999),
    local(12, 0),
    local(12, 0, 0, 1),
    local(12, 1),
    local(13, 0),
    local(23, 59, 59, 999),
    new Date(2026, 11, 30, 0, 0, 0).getTime(),
  ];

  it.each(INSTANTS)("renders %i the same in the panel and the shell", (at) => {
    expect(formatClock(at)).toBe(shellFormatClock(at));
  });

  it("is a real clock time, not an empty string", () => {
    for (const at of INSTANTS) expect(formatClock(at)).toMatch(/\d/);
  });
});

describe("minutesLeft", () => {
  it("rounds up, and is never negative", () => {
    expect(minutesLeft(NOW + 2 * MIN, NOW)).toBe(2);
    expect(minutesLeft(NOW + 2 * MIN - 1, NOW)).toBe(2);
    expect(minutesLeft(NOW + MIN + 1, NOW)).toBe(2);
    expect(minutesLeft(NOW + MIN, NOW)).toBe(1);
    expect(minutesLeft(NOW + 1, NOW)).toBe(1);
    expect(minutesLeft(NOW, NOW)).toBe(0);
    expect(minutesLeft(NOW - 10 * MIN, NOW)).toBe(0);
  });

  it("agrees with the words for every boundary", () => {
    for (const ms of BOUNDARY_MS) {
      expect(formatDuration(ms)).toBe(formatDuration(minutesLeft(NOW + ms, NOW) * MIN));
    }
  });

  it("never reports a negative remainder", () => {
    expect(msLeft(NOW - 1, NOW)).toBe(0);
    expect(msLeft(NOW + 1, NOW)).toBe(1);
  });
});

describe("nextTickDelay", () => {
  it("waits for the boundary itself, where the rounded-up value changes", () => {
    // ceil(r / 60 000) is k for r in ((k-1)*60 000, k*60 000], so the value drops AT the
    // boundary, not a millisecond after it.
    expect(nextTickDelay(NOW + 90_000, NOW)).toBe(30_000);
    expect(minutesLeft(NOW + 90_000, NOW)).toBe(2);
    expect(minutesLeft(NOW + 90_000, NOW + 29_999)).toBe(2);
    expect(minutesLeft(NOW + 90_000, NOW + 30_000)).toBe(1);
  });

  it("waits a whole minute when the boundary is exactly now", () => {
    expect(nextTickDelay(NOW + 2 * MIN, NOW)).toBe(MIN);
    expect(nextTickDelay(NOW, NOW)).toBe(MIN);
  });

  it("never returns a negative delay for an end that has passed", () => {
    expect(nextTickDelay(NOW - 90_000, NOW)).toBe(30_000);
    expect(nextTickDelay(NOW - 30_000, NOW)).toBe(30_000);
  });
});

describe("the panel's time left", () => {
  it("re-renders at the minute boundary and not before", async () => {
    installChrome({ value: snapshot({ endsAt: NOW + 30 * MIN + 20_000 }) });
    const view = renderPanel();
    const shown = (): string | null => view.container.querySelector(".fb-muted")?.textContent ?? null;
    await waitFor(() => {
      expect(shown()).toBe(format("label.timeLeft", { timeLeft: "31 min" }));
    });

    // One second before the boundary nothing has changed.
    await vi.advanceTimersByTimeAsync(19_000);
    expect(shown()).toBe(format("label.timeLeft", { timeLeft: "31 min" }));

    await vi.advanceTimersByTimeAsync(1_100);
    await waitFor(() => {
      expect(shown()).toBe(format("label.timeLeft", { timeLeft: "30 min" }));
    });
  });

  it("renders exactly what formatDuration says, at every boundary", async () => {
    // The regression guard for the two implementations that used to disagree: whatever the
    // service worker would put in a notification, the panel puts on screen.
    //
    // The clock is pinned hard here (no shouldAdvanceTime), because at ms = 1 even a
    // millisecond of real time between render and assertion would change the answer — and
    // then the test, not the panel, would be the thing that is wrong.
    for (const ms of BOUNDARY_MS) {
      vi.useFakeTimers({ shouldAdvanceTime: false });
      vi.setSystemTime(NOW);
      installChrome({ value: snapshot({ endsAt: NOW + ms }) });
      const view = renderPanel();
      // The snapshot read resolves in a microtask, not a timer, so flushing act is enough.
      await act(async () => {
        await Promise.resolve();
      });
      expect(view.container.querySelector(".fb-muted")?.textContent).toBe(
        format("label.timeLeft", { timeLeft: formatDuration(ms) }),
      );
      cleanup();
      uninstallChrome();
    }
  });

  it("changes the number once a minute, never once a second", async () => {
    installChrome({ value: snapshot({ endsAt: NOW + 30 * MIN + 20_000 }) });
    const view = renderPanel();
    const shown = (): string => view.container.querySelector(".fb-muted")?.textContent ?? "";
    await waitFor(() => {
      expect(shown()).toBe(format("label.timeLeft", { timeLeft: "31 min" }));
    });

    // Step a second at a time for five minutes and record when the words change.
    const changedAt: number[] = [];
    let last = shown();
    for (let second = 1; second <= 300; second++) {
      await vi.advanceTimersByTimeAsync(1_000);
      const next = shown();
      if (next !== last) {
        changedAt.push(second);
        last = next;
      }
    }
    expect(last).toBe(format("label.timeLeft", { timeLeft: "26 min" }));
    expect(changedAt).toHaveLength(5);
    for (let i = 1; i < changedAt.length; i++) {
      expect((changedAt[i] ?? 0) - (changedAt[i - 1] ?? 0)).toBe(60);
    }
  });

  it("keeps the same minutes while PAUSED, ten minutes later (§2.3)", async () => {
    // The frozen remainder is `endsAt - pausedAt`, both from the same snapshot. Ten minutes
    // of wall clock must not move it: a pause republishes nothing, so a panel that read
    // `endsAt - now` would count down through a pause (see the Day 13 report).
    const paused = snapshot({ state: "PAUSED", pausedAt: NOW, endsAt: NOW + 25 * MIN });
    installChrome({ value: paused });
    const view = renderPanel();
    const shown = (): string | null => view.container.querySelector(".fb-muted")?.textContent ?? null;
    await waitFor(() => {
      expect(shown()).toBe(format("label.timeLeft", { timeLeft: "25 min" }));
    });
    // What the engine froze, and what reading it against the wall clock would have said.
    expect((paused.session?.endsAt ?? 0) - (paused.session?.pausedAt ?? 0)).toBe(25 * MIN);
    expect(minutesLeft(paused.session?.endsAt ?? 0, NOW + 10 * MIN)).toBe(15);

    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(shown()).toBe(format("label.timeLeft", { timeLeft: "25 min" }));
    // And no timer was scheduled for a value that cannot change.
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops waking up once the displayed value reaches zero (m11)", async () => {
    installChrome({ value: snapshot({ endsAt: NOW + 2 * MIN }) });
    const view = renderPanel();
    const shown = (): string => view.container.querySelector(".fb-muted")?.textContent ?? "";
    await waitFor(() => {
      expect(shown()).toBe(format("label.timeLeft", { timeLeft: "2 min" }));
    });
    // D-066: settle before counting. `waitFor` drives the fake clock itself, so the poll
    // that sees the new text can land in the instant between the minute timer firing and
    // the effect re-arming the next one, where the count is 0 — seen once in five full
    // suites and never in five isolated runs. The count cannot be asserted *inside* the
    // `waitFor` either: `waitFor`'s own polling timers are live there, and it reads 3.
    await settle();
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(MIN);
    await waitFor(() => {
      expect(shown()).toBe(format("label.timeLeft", { timeLeft: "1 min" }));
    });
    await settle();
    expect(vi.getTimerCount()).toBe(1);

    // At zero there is nothing left to count: the panel waits for the engine's snapshot
    // instead of waking once a minute, for as long as the panel stays open.
    await vi.advanceTimersByTimeAsync(MIN);
    await waitFor(() => {
      expect(shown()).toBe(format("label.timeLeft", { timeLeft: "0 min" }));
    });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60 * MIN);
    expect(shown()).toBe(format("label.timeLeft", { timeLeft: "0 min" }));
    expect(vi.getTimerCount()).toBe(0);
  });
});

/**
 * D-055. `remainingMsOf` tests for `pausedAt`, not for a state: the engine emits it
 * whenever the session clock is stopped, which is PAUSED *and* ON_BREAK since Day 14
 * (API_CONTRACTS §6). No view renders a session remainder during a break today — the break
 * view shows the break's own end time — so these pin the rule directly rather than through
 * a render that would assert nothing.
 */
describe("remainingMsOf (the frozen-remainder rule)", () => {
  const sess = (over: Partial<SnapshotSession>): SnapshotSession => ({ ...SESSION, ...over });

  it("uses the pair while ON_BREAK, and the clock cannot move it", () => {
    const onBreak = sess({
      state: "ON_BREAK",
      pausedAt: NOW,
      endsAt: NOW + 25 * MIN,
      breakEndsAt: NOW + 5 * MIN,
    });
    expect(remainingMsOf(onBreak, NOW)).toBe(25 * MIN);
    expect(remainingMsOf(onBreak, NOW + 10 * MIN)).toBe(25 * MIN);
    expect(remainingMsOf(onBreak, NOW + 60 * MIN)).toBe(25 * MIN);
    // What reading `endsAt - now` would have said instead — the fault, in one line.
    expect(msLeft(onBreak.endsAt, NOW + 10 * MIN)).toBe(15 * MIN);
    // The break's own end time is never mistaken for the session's remainder.
    expect(remainingMsOf(onBreak, NOW)).not.toBe(msLeft(onBreak.breakEndsAt ?? 0, NOW));
  });

  it("uses the pair while PAUSED, exactly as before", () => {
    const paused = sess({ state: "PAUSED", pausedAt: NOW, endsAt: NOW + 25 * MIN });
    expect(remainingMsOf(paused, NOW)).toBe(25 * MIN);
    expect(remainingMsOf(paused, NOW + 10 * MIN)).toBe(25 * MIN);
  });

  it("falls back to the clock when the clock is running (no pausedAt)", () => {
    const active = sess({ endsAt: NOW + 25 * MIN });
    expect(active.pausedAt).toBeUndefined();
    expect(remainingMsOf(active, NOW)).toBe(25 * MIN);
    expect(remainingMsOf(active, NOW + 10 * MIN)).toBe(15 * MIN);
  });

  it("never goes negative, from either branch", () => {
    expect(remainingMsOf(sess({ state: "PAUSED", pausedAt: NOW + MIN, endsAt: NOW }), NOW)).toBe(0);
    expect(remainingMsOf(sess({ endsAt: NOW - MIN }), NOW)).toBe(0);
  });

  it("the break view shows the break's end and no session remainder (so the rule is latent here)", async () => {
    // If a remainder is ever added to this view, the assertion below fails and whoever adds
    // it has to say what the right number is. Today the frozen value is simply not rendered.
    installChrome({
      value: snapshot({ state: "ON_BREAK", pausedAt: NOW, endsAt: NOW + 25 * MIN, breakEndsAt: NOW + 5 * MIN }),
    });
    const view = renderPanel();
    await waitFor(() => {
      expect(view.container.querySelector(".fb-muted")?.textContent).toBe(
        format("break.started", { time: formatClock(NOW + 5 * MIN) }),
      );
    });
    expect(view.container.textContent).not.toContain(format("label.timeLeft", { timeLeft: "25 min" }));
    expect(view.container.textContent).not.toContain(format("label.timeLeft", { timeLeft: "15 min" }));
  });
});
