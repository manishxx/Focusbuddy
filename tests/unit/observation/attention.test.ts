// ATTENTION_SPEC §3.1 (ARCHITECTURE §13 V7 / owner check M20): the 2 s unfocus
// debounce with an injected timer. A regain inside the window cancels it entirely
// and sends nothing; a regain is immediate.
import { describe, expect, it } from "vitest";
import type { SessionInput } from "../../../src/core/session";
import {
  createAttention,
  DIAG_FOCUS,
  UNFOCUS_DEBOUNCE_MS,
  type AttentionTracker,
} from "../../../src/shell/observation/attention";
import type { Timer } from "../../../src/shell/observation/resolver";

type Scheduled = { run: () => void; ms: number; cleared: boolean; ran: boolean };

function rig(options: { ok?: boolean; reject?: boolean } = {}) {
  const timers: Scheduled[] = [];
  const sent: SessionInput[] = [];
  const diag: string[] = [];
  let now = 1_000;
  const schedule = (run: () => void, ms: number): Timer => {
    const entry: Scheduled = { run, ms, cleared: false, ran: false };
    timers.push(entry);
    return {
      clear: () => {
        entry.cleared = true;
      },
    };
  };
  const tracker: AttentionTracker = createAttention({
    submit: (input) => {
      sent.push(input);
      return options.reject === true ? Promise.reject(new Error("boom")) : Promise.resolve({ ok: options.ok ?? true });
    },
    now: () => now,
    diag: (code) => diag.push(code),
    schedule,
  });
  /**
   * Fires the pending timers, as the real clock would after the debounce. A timer that
   * has already fired is not fired again: a real `setTimeout` is one-shot, and firing
   * it twice made a second `fire()` later in a test send a phantom input.
   */
  const fire = (): void => {
    for (const t of timers) {
      if (t.cleared || t.ran) continue;
      t.ran = true;
      t.run();
    }
  };
  return { tracker, timers, sent, diag, fire, advance: (ms: number) => (now += ms) };
}

describe("the 2 s unfocus debounce", () => {
  it("holds a lost focus for exactly 2,000 ms and then sends one input", async () => {
    const r = rig();
    r.tracker.focusChanged(false);
    expect(r.sent).toEqual([]);
    expect(r.tracker.stats()).toEqual({ reported: true, pending: true });
    expect(r.timers).toHaveLength(1);
    expect(r.timers[0]?.ms).toBe(2_000);
    expect(UNFOCUS_DEBOUNCE_MS).toBe(2_000);
    r.advance(2_000);
    r.fire();
    await r.tracker.settled();
    expect(r.sent).toEqual([{ kind: "focus", focused: false, at: 3_000 }]);
    expect(r.tracker.stats()).toEqual({ reported: false, pending: false });
  });

  it("a regain inside the window cancels it ENTIRELY: no input at all", async () => {
    const r = rig();
    r.tracker.focusChanged(false);
    r.advance(500);
    r.tracker.focusChanged(true);
    expect(r.timers[0]?.cleared).toBe(true);
    expect(r.tracker.stats()).toEqual({ reported: true, pending: false });
    // Even if the cancelled timer somehow ran, nothing new is scheduled.
    r.advance(5_000);
    r.fire();
    await r.tracker.settled();
    expect(r.sent).toEqual([]);
  });

  it("a regain after the unfocus was sent is immediate", async () => {
    const r = rig();
    r.tracker.focusChanged(false);
    r.advance(2_000);
    r.fire();
    await r.tracker.settled();
    r.advance(10);
    r.tracker.focusChanged(true);
    await r.tracker.settled();
    expect(r.sent).toEqual([
      { kind: "focus", focused: false, at: 3_000 },
      { kind: "focus", focused: true, at: 3_010 },
    ]);
    expect(r.timers).toHaveLength(1); // the regain needs no timer
  });

  it("repeated unfocus events do not restart or stack the timer", async () => {
    const r = rig();
    r.tracker.focusChanged(false);
    r.advance(1_500);
    r.tracker.focusChanged(false);
    r.tracker.focusChanged(false);
    expect(r.timers).toHaveLength(1);
    r.advance(500);
    r.fire();
    await r.tracker.settled();
    expect(r.sent).toHaveLength(1);
    // Another unfocus while already reported unfocused sends nothing.
    r.tracker.focusChanged(false);
    expect(r.timers).toHaveLength(1);
    expect(r.sent).toHaveLength(1);
  });

  it("D-036 C1: every regain is submitted, because the tracker's memory dies with the worker", async () => {
    const r = rig();
    // A fresh evaluation after a restart while Chrome was unfocused: the stored state
    // says `browserFocused: false` and only this event can correct it. Suppressing it
    // as "redundant" left every later segment stamped BROWSER_UNFOCUSED for the rest of
    // the session. It starts no timer either way.
    r.tracker.focusChanged(true);
    r.tracker.focusChanged(true);
    await r.tracker.settled();
    expect(r.sent).toEqual([
      { kind: "focus", focused: true, at: 1_000 },
      { kind: "focus", focused: true, at: 1_000 },
    ]);
    expect(r.timers).toEqual([]);
  });

  it("flap: false → true → false sends only the second unfocus, once", async () => {
    const r = rig();
    r.tracker.focusChanged(false);
    r.advance(100);
    r.tracker.focusChanged(true);
    r.advance(100);
    r.tracker.focusChanged(false);
    expect(r.sent).toEqual([]);
    r.advance(2_000);
    r.fire();
    await r.tracker.settled();
    expect(r.sent).toEqual([{ kind: "focus", focused: false, at: 3_200 }]);
  });

  it("reset drops a pending unfocus and forgets the last value (session end, delete-all)", async () => {
    const r = rig();
    r.tracker.focusChanged(false);
    r.tracker.reset();
    expect(r.timers[0]?.cleared).toBe(true);
    r.fire();
    await r.tracker.settled();
    expect(r.sent).toEqual([]);
    expect(r.tracker.stats()).toEqual({ reported: true, pending: false });
  });

  it("reset drops the pending timer and the next unfocus is debounced afresh", async () => {
    const r = rig();
    r.tracker.focusChanged(false);
    r.advance(2_000);
    r.fire();
    await r.tracker.settled();
    expect(r.sent).toHaveLength(1);
    r.tracker.reset();
    // The regain is still submitted (C1): `reset` forgets a *pending* unfocus, it does
    // not give the tracker authority to decide the engine already knows.
    r.tracker.focusChanged(true);
    await r.tracker.settled();
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toMatchObject({ kind: "focus", focused: true });
    // And a later unfocus still waits the full window rather than firing at once.
    r.tracker.focusChanged(false);
    expect(r.sent).toHaveLength(2);
    r.advance(2_000);
    r.fire();
    await r.tracker.settled();
    expect(r.sent).toHaveLength(3);
  });

  it("a refused or failed submit records a diag code, never a host or a title", async () => {
    const refused = rig({ ok: false });
    refused.tracker.focusChanged(false);
    refused.advance(2_000);
    refused.fire();
    await refused.tracker.settled();
    expect(refused.diag).toEqual([DIAG_FOCUS]);
    expect(DIAG_FOCUS).toMatch(/^[A-Z][A-Z0-9_]{2,40}$/);

    const threw = rig({ reject: true });
    threw.tracker.focusChanged(false);
    threw.advance(2_000);
    threw.fire();
    await threw.tracker.settled();
    expect(threw.diag).toEqual([DIAG_FOCUS]);
  });

  it("the default debounce uses a real timer when none is injected", async () => {
    const sent: SessionInput[] = [];
    const tracker = createAttention({
      submit: (input) => {
        sent.push(input);
        return Promise.resolve({ ok: true });
      },
      now: () => 7,
      debounceMs: 1,
    });
    tracker.focusChanged(false);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await tracker.settled();
    expect(sent).toEqual([{ kind: "focus", focused: false, at: 7 }]);
    tracker.reset();
  });
});
