// ATTENTION_SPEC (Day 10, D-034): the derivation table, the `focus` input, the
// segments an attention change writes (AC-19), the auto-pause rules against the
// DERIVED value, startup's re-read of both raw signals, and the v1.6 validators.
import { describe, expect, it } from "vitest";
import type { Observation } from "../../../src/core/observation";
import {
  DEFAULT_SIGNALS,
  deriveAttention,
  detectionIntervalSec,
  MIN_DETECTION_INTERVAL_SEC,
  withSignals,
  type AttentionSignals,
} from "../../../src/core/session/attention";
import type { Effect, SessionInput } from "../../../src/core/session/types";
import { SEGMENT_CAP } from "../../../src/core/storage/limits";
import { validateActiveState, validateSegment } from "../../../src/core/storage/validate";
import type { ActiveState, Attention, IdleStateName, Segment } from "../../../src/core/types";
import { cmd, draft, MIN, run, started, T0, valid } from "./helpers";

const IDLE_STATES: IdleStateName[] = ["active", "idle", "locked"];

const obs = (over: Partial<Observation> = {}): SessionInput => ({
  kind: "observation",
  obs: {
    tabId: 7,
    host: "docs.example.com",
    at: T0 + MIN,
    flags: { excluded: false, internal: false, placeholder: false, ephemeral: false },
    // The title is read in memory by the classifier and never stored (D-028). The
    // default draft allows `docs.example.com`, which is not mixed-use, so every
    // observation here is RELEVANT / allowed_host whatever the title says (AC-22).
    volatile: { title: "Quarterly report" },
    ...over,
  },
});

const appended = (fx: Effect[]): Segment[] => fx.flatMap((e) => (e.type === "AppendSegment" ? [e.segment] : []));
const closed = (fx: Effect[]) => fx.flatMap((e) => (e.type === "CloseSegment" ? [e] : []));
const idle = (state: IdleStateName, at: number): SessionInput => ({ kind: "idle", state, at });
const focus = (focused: boolean, at: number): SessionInput => ({ kind: "focus", focused, at });

/** An ACTIVE session with one open segment, opened at T0 + 1 min. */
function withOpenSegment(): ActiveState {
  return valid(run(started(), obs(), T0 + MIN));
}

describe("deriveAttention: the §2 table, exhaustively", () => {
  const table: Array<[IdleStateName, boolean, Attention]> = [
    ["locked", true, "LOCKED"],
    ["locked", false, "LOCKED"],
    ["idle", true, "IDLE"],
    ["idle", false, "IDLE"],
    ["active", false, "BROWSER_UNFOCUSED"],
    ["active", true, "ACTIVE_INPUT"],
  ];
  it("covers all 3 × 2 combinations, most severe wins", () => {
    expect(table).toHaveLength(IDLE_STATES.length * 2);
    for (const [idleState, browserFocused, want] of table) {
      expect(deriveAttention({ idleState, browserFocused }), `${idleState}/${String(browserFocused)}`).toBe(want);
    }
  });

  it("a locked screen outranks an unfocused window, and both outrank 'typing somewhere'", () => {
    expect(deriveAttention({ idleState: "locked", browserFocused: false })).toBe("LOCKED");
    expect(deriveAttention({ idleState: "idle", browserFocused: false })).toBe("IDLE");
    expect(deriveAttention({ idleState: "active", browserFocused: false })).not.toBe("ACTIVE_INPUT");
  });

  it("a session starts 'the user is here'", () => {
    expect(DEFAULT_SIGNALS).toEqual({ idleState: "active", browserFocused: true });
    expect(deriveAttention(DEFAULT_SIGNALS)).toBe("ACTIVE_INPUT");
    const st = started();
    expect([st.idleState, st.browserFocused, st.attention]).toEqual(["active", true, "ACTIVE_INPUT"]);
  });
});

describe("withSignals: attentionSince moves only when the derived value changes", () => {
  it("a raw flap that doesn't change the derived value costs no attentionSince move", () => {
    const st = { ...started(), idleState: "locked" as const, attention: "LOCKED" as const };
    const r = withSignals(st, { browserFocused: false }, T0 + 5 * MIN);
    expect(r.changed).toBe(false);
    expect(r.state.attention).toBe("LOCKED");
    expect(r.state.browserFocused).toBe(false);
    expect(r.state.attentionSince).toBe(st.attentionSince);
  });

  it("an unchanged signal returns the very same object", () => {
    const st = started();
    expect(withSignals(st, { idleState: "active", browserFocused: true }, T0 + MIN).state).toBe(st);
  });

  it("a derived change moves attentionSince to the event's time", () => {
    const r = withSignals(started(), { idleState: "idle" }, T0 + 3 * MIN);
    expect([r.changed, r.state.attention, r.state.attentionSince]).toEqual([true, "IDLE", T0 + 3 * MIN]);
  });
});

describe("detectionIntervalSec: clamped to Chrome's 15 s minimum (FR-M3)", () => {
  it("clamps, floors and survives nonsense", () => {
    expect(MIN_DETECTION_INTERVAL_SEC).toBe(15);
    expect(detectionIntervalSec(300)).toBe(300);
    expect(detectionIntervalSec(15)).toBe(15);
    expect(detectionIntervalSec(1)).toBe(15);
    expect(detectionIntervalSec(0)).toBe(15);
    expect(detectionIntervalSec(-60)).toBe(15);
    expect(detectionIntervalSec(20.9)).toBe(20);
    expect(detectionIntervalSec(Number.NaN)).toBe(15);
    expect(detectionIntervalSec(Number.POSITIVE_INFINITY)).toBe(15);
  });
});

describe("the focus input (new in v1.6)", () => {
  it("losing focus derives BROWSER_UNFOCUSED and stores the raw signal", () => {
    const st = valid(run(started(), focus(false, T0 + MIN), T0 + MIN));
    expect([st.attention, st.browserFocused, st.attentionSince]).toEqual(["BROWSER_UNFOCUSED", false, T0 + MIN]);
  });

  it("regaining focus returns to ACTIVE_INPUT", () => {
    const off = valid(run(started(), focus(false, T0 + MIN), T0 + MIN));
    const on = valid(run(off, focus(true, T0 + 2 * MIN), T0 + 2 * MIN));
    expect([on.attention, on.browserFocused, on.attentionSince]).toEqual(["ACTIVE_INPUT", true, T0 + 2 * MIN]);
  });

  it("the same value again changes nothing; a non-boolean is ignored; no session is a no-op", () => {
    const off = valid(run(started(), focus(false, T0 + MIN), T0 + MIN));
    expect(run(off, focus(false, T0 + 2 * MIN), T0 + 2 * MIN)).toEqual({ state: off, effects: [] });
    expect(run(off, { kind: "focus", focused: "no" as unknown as boolean, at: T0 }, T0 + MIN)).toEqual({
      state: off,
      effects: [],
    });
    expect(run(null, focus(false, T0), T0)).toEqual({ state: null, effects: [] });
  });

  it("the event time is clamped to now and never before the last change", () => {
    const st = valid(run(started(), focus(false, T0 + 99 * MIN), T0 + MIN));
    expect(st.attentionSince).toBe(T0 + MIN);
    const back = valid(run(st, focus(true, T0 - 5 * MIN), T0 + 2 * MIN));
    expect(back.attentionSince).toBe(T0 + MIN); // clamped to the previous attentionSince
  });

  it("an unfocused window outranks nothing: a locked screen keeps LOCKED", () => {
    const locked = valid(run(started(), idle("locked", T0 + MIN), T0 + MIN));
    const r = run(locked, focus(false, T0 + 2 * MIN), T0 + 2 * MIN);
    const st = valid(r);
    expect([st.attention, st.attentionSince]).toEqual(["LOCKED", T0 + MIN]);
    expect(appended(r.effects)).toHaveLength(0); // no derived change → no segment
  });
});

describe("AC-19: an attention change closes and opens a segment", () => {
  it("every transition writes exactly one close and one open with the new attention", () => {
    const base = withOpenSegment();
    const transitions: Array<[SessionInput, Attention]> = [
      [idle("idle", T0 + 2 * MIN), "IDLE"],
      [idle("locked", T0 + 2 * MIN), "LOCKED"],
      [focus(false, T0 + 2 * MIN), "BROWSER_UNFOCUSED"],
    ];
    for (const [input, want] of transitions) {
      const r = run(base, input, T0 + 2 * MIN);
      const next = valid(r);
      const opens = appended(r.effects);
      const closes = closed(r.effects);
      expect(closes, want).toHaveLength(1);
      expect(opens, want).toHaveLength(1);
      expect(closes[0]).toEqual({ type: "CloseSegment", sessionId: next.session.id, seq: 0, end: T0 + 2 * MIN });
      expect(opens[0]).toEqual({
        sessionId: next.session.id,
        seq: 1,
        start: T0 + 2 * MIN,
        host: "docs.example.com",
        class: "RELEVANT",
        reason: "allowed_host",
        attention: want,
      });
      expect(validateSegment(opens[0]).ok).toBe(true);
      expect(next.current).toEqual({
        segmentSeq: 1,
        tabId: 7,
        host: "docs.example.com",
        class: "RELEVANT",
        reason: "allowed_host",
        since: T0 + 2 * MIN,
      });
      expect(next.segSeq).toBe(2);
      // The CloseSegment and AppendSegment come before the snapshot.
      expect(r.effects.map((e) => e.type)).toEqual(["CloseSegment", "AppendSegment", "PublishSnapshot"]);
    }
  });

  it("the returning transition writes a segment too, so idle time is separable", () => {
    const away = valid(run(withOpenSegment(), idle("idle", T0 + 2 * MIN), T0 + 2 * MIN));
    const r = run(away, idle("active", T0 + 5 * MIN), T0 + 5 * MIN);
    const opens = appended(r.effects);
    expect(closed(r.effects)[0]).toMatchObject({ seq: 1, end: T0 + 5 * MIN });
    expect(opens[0]).toMatchObject({ seq: 2, start: T0 + 5 * MIN, attention: "ACTIVE_INPUT" });
  });

  it("a raw change that doesn't change the derived value writes nothing", () => {
    const locked = valid(run(withOpenSegment(), idle("locked", T0 + 2 * MIN), T0 + 2 * MIN));
    const r = run(locked, focus(false, T0 + 3 * MIN), T0 + 3 * MIN);
    expect(appended(r.effects)).toHaveLength(0);
    expect(closed(r.effects)).toHaveLength(0);
    expect(valid(r).browserFocused).toBe(false);
  });

  it("nothing is written with no open segment; the next observation opens one with the value", () => {
    const st = started();
    const r = run(st, idle("idle", T0 + MIN), T0 + MIN);
    expect(appended(r.effects)).toHaveLength(0);
    expect(closed(r.effects)).toHaveLength(0);
    const next = valid(r);
    expect(next.attention).toBe("IDLE");
    const after = run(next, obs({ at: T0 + 2 * MIN }), T0 + 2 * MIN);
    expect(appended(after.effects)[0]).toMatchObject({ seq: 0, attention: "IDLE" });
  });

  it("nothing is written while PAUSED or ON_BREAK, but the change is still stored", () => {
    for (const command of ["session.pause", "break.start"]) {
      const open = withOpenSegment();
      const st = valid(run(open, cmd(command, command === "break.start" ? { minutes: 5 } : {}), T0 + 2 * MIN));
      const r = run(st, idle("locked", T0 + 3 * MIN), T0 + 3 * MIN);
      const next = valid(r);
      expect(appended(r.effects), command).toHaveLength(0);
      expect(closed(r.effects), command).toHaveLength(0);
      expect([next.attention, next.idleState], command).toEqual(["LOCKED", "locked"]);
      expect(next.session.state, command).toBe(command === "break.start" ? "ON_BREAK" : "PAUSED");
    }
  });

  it("the boundary never moves backwards past the open segment's start", () => {
    const open = withOpenSegment(); // current.since = T0 + 1 min
    // A back-dated idle event from before the segment opened.
    const r = run(open, idle("idle", T0 + 30 * 1_000), T0 + 2 * MIN);
    expect(closed(r.effects)[0]?.end).toBe(T0 + MIN);
    expect(appended(r.effects)[0]?.start).toBe(T0 + MIN);
  });

  it("at the cap the change is absorbed into the held row (D-032)", () => {
    const cap = 3;
    let st = started();
    for (let i = 0; i < cap + 1; i++) {
      st = valid(run(st, obs({ tabId: 10 + i, at: T0 + (i + 1) * MIN }), T0 + (i + 1) * MIN, { segmentCap: cap }));
    }
    expect(st.current?.segmentSeq).toBe(cap - 1);
    const r = run(st, idle("idle", T0 + 10 * MIN), T0 + 10 * MIN, { segmentCap: cap });
    const next = valid(r);
    expect(appended(r.effects)).toHaveLength(0);
    expect(closed(r.effects)).toHaveLength(0);
    expect(next.attention).toBe("IDLE");
    expect(next.segSeq).toBe(cap - 1);
    expect(next.current?.segmentSeq).toBe(cap - 1);
  });

  it("D-036 M5: SEGMENT_CAP really is the reducer's default cap", () => {
    // Built directly at the cap, because reaching it through 5,000 observations is not
    // a unit test. With no injected cap the attention change must be absorbed into the
    // held row exactly as the injected-cap case above is.
    const base = withOpenSegment();
    const atCap: ActiveState = {
      ...base,
      segSeq: SEGMENT_CAP - 1,
      ...(base.current !== undefined && { current: { ...base.current, segmentSeq: SEGMENT_CAP - 1 } }),
    };
    expect(validateActiveState(atCap).ok).toBe(true);
    const r = run(atCap, idle("idle", T0 + 4 * MIN), T0 + 4 * MIN);
    expect(appended(r.effects)).toHaveLength(0);
    expect(closed(r.effects)).toHaveLength(0);
    const next = valid(r);
    expect(next.attention).toBe("IDLE");
    expect(next.segSeq).toBe(SEGMENT_CAP - 1);
    expect(next.current?.segmentSeq).toBe(SEGMENT_CAP - 1);
  });
});

describe("auto-pause reads the DERIVED value (§5)", () => {
  it("BROWSER_UNFOCUSED has no auto-pause rule of its own: working in another app is fine", () => {
    const st = valid(run(started(), focus(false, T0 + MIN), T0 + MIN));
    // Longer than both absence rules (10 min locked, 30 min idle), inside the session.
    const r = run(st, { kind: "tick" }, T0 + 55 * MIN);
    expect(valid(r).session.state).toBe("ACTIVE");
    expect(valid(r).session.pauses).toEqual([]);
  });

  it("an unfocused window never counts toward the idle clock: the clock starts when idle does", () => {
    const unfocused = valid(run(started(), focus(false, T0 + MIN), T0 + MIN));
    const nowIdle = valid(run(unfocused, idle("idle", T0 + 20 * MIN), T0 + 20 * MIN));
    expect(nowIdle.attentionSince).toBe(T0 + 20 * MIN);
    // 29 min after the idle began (49 after the unfocus): not yet.
    expect(valid(run(nowIdle, { kind: "tick" }, T0 + 49 * MIN)).session.state).toBe("ACTIVE");
    expect(valid(run(nowIdle, { kind: "tick" }, T0 + 50 * MIN)).session.state).toBe("PAUSED");
  });

  it("LOCKED ≥ 10 min still auto-pauses from attentionSince, derived from the raw signal", () => {
    const locked = valid(run(started(), idle("locked", T0 + MIN), T0 + MIN));
    const r = run(locked, { kind: "tick" }, T0 + 11 * MIN);
    const st = valid(r);
    expect(st.session.state).toBe("PAUSED");
    expect(st.session.pauses).toEqual([{ from: T0 + MIN, kind: "auto_absent" }]);
    expect(st.session.awaitingContinue).toBe(true);
  });

  it("a locked screen while the browser is unfocused still auto-pauses (severity, not recency)", () => {
    const unfocused = valid(run(started(), focus(false, T0 + MIN), T0 + MIN));
    const locked = valid(run(unfocused, idle("locked", T0 + 2 * MIN), T0 + 2 * MIN));
    expect(locked.attention).toBe("LOCKED");
    // Focus comes back while the screen is still locked: v0's "last event wins" would
    // have reported ACTIVE_INPUT here and never paused.
    const back = valid(run(locked, focus(true, T0 + 3 * MIN), T0 + 3 * MIN));
    expect(back.attention).toBe("LOCKED");
    expect(valid(run(back, { kind: "tick" }, T0 + 13 * MIN)).session.state).toBe("PAUSED");
  });

  it("an auto-pause triggered by the idle event keeps the segment it wrote", () => {
    const open = withOpenSegment();
    // Back-dated by 31 min (as the engine back-dates a real `idle`).
    const r = run(open, idle("idle", T0 + 2 * MIN), T0 + 33 * MIN);
    const st = valid(r);
    expect(st.session.state).toBe("PAUSED");
    expect(appended(r.effects)[0]).toMatchObject({ seq: 1, attention: "IDLE", start: T0 + 2 * MIN });
    expect(closed(r.effects)[0]).toMatchObject({ seq: 0, end: T0 + 2 * MIN });
  });
});

describe("the PAUSED + awaitingContinue continue path (Day 07, kept)", () => {
  const away = (): ActiveState => {
    const locked = valid(run(started(), idle("locked", T0 + MIN), T0 + MIN));
    return valid(run(locked, { kind: "tick" }, T0 + 11 * MIN));
  };

  it("idle 'active' shows the continue notification once, then never again", () => {
    const st = away();
    expect(st.session.awaitingContinue).toBe(true);
    const r = run(st, idle("active", T0 + 12 * MIN), T0 + 12 * MIN);
    const next = valid(r);
    expect(r.effects.filter((e) => e.type === "ShowNotification")).toHaveLength(1);
    expect(r.effects[0]).toMatchObject({ type: "ShowNotification", id: `fb.continue.${st.session.id}` });
    expect(next.notified.continuePrompt).toBe(T0 + 12 * MIN);
    expect(next.idleState).toBe("active");
    const again = run(next, idle("active", T0 + 13 * MIN), T0 + 13 * MIN);
    expect(again.effects.filter((e) => e.type === "ShowNotification")).toHaveLength(0);
  });

  it("it fires on the raw idle signal even with the browser in the background", () => {
    const st = valid(run(away(), focus(false, T0 + 11 * MIN), T0 + 11 * MIN));
    const r = run(st, idle("active", T0 + 12 * MIN), T0 + 12 * MIN);
    expect(r.effects.filter((e) => e.type === "ShowNotification")).toHaveLength(1);
    // The stored attention is still the derived value.
    expect(valid(r).attention).toBe("BROWSER_UNFOCUSED");
  });

  it("session.continue restores both raw signals, so a stale LOCKED can't auto-pause again", () => {
    const st = valid(run(away(), cmd("session.continue"), T0 + 12 * MIN));
    expect([st.idleState, st.browserFocused, st.attention]).toEqual(["active", true, "ACTIVE_INPUT"]);
    expect(valid(run(st, { kind: "tick" }, T0 + 25 * MIN)).session.state).toBe("ACTIVE");
  });
});

describe("startup re-reads both raw signals (§2.1)", () => {
  const startup = (over: Partial<Extract<SessionInput, { kind: "startup" }>> = {}): SessionInput => ({
    kind: "startup",
    ...over,
  });

  it("applies the re-read idle state and focus", () => {
    const st = withOpenSegment();
    const r = run(st, startup({ idleState: "locked", browserFocused: false }), T0 + 2 * MIN);
    const next = valid(r);
    expect([next.idleState, next.browserFocused, next.attention]).toEqual(["locked", false, "LOCKED"]);
    expect(next.attentionSince).toBe(T0 + 2 * MIN);
    // AC-19 applies at startup too: the open segment is closed and reopened.
    expect(appended(r.effects)[0]).toMatchObject({ seq: 1, attention: "LOCKED" });
  });

  it("an absent signal keeps what is stored (the read failed)", () => {
    const unfocused = valid(run(started(), focus(false, T0 + MIN), T0 + MIN));
    const next = valid(run(unfocused, startup({ idleState: "active" }), T0 + 2 * MIN));
    expect([next.idleState, next.browserFocused, next.attention]).toEqual(["active", false, "BROWSER_UNFOCUSED"]);
    const none = valid(run(unfocused, startup(), T0 + 2 * MIN));
    expect([none.idleState, none.browserFocused, none.attention]).toEqual(["active", false, "BROWSER_UNFOCUSED"]);
  });

  it("re-reading the same value publishes nothing extra", () => {
    const st = started();
    const plain = run(st, startup(), T0 + MIN);
    const same = run(st, startup({ idleState: "active", browserFocused: true }), T0 + MIN);
    expect(same.effects.map((e) => e.type)).toEqual(plain.effects.map((e) => e.type));
    expect(same.effects.filter((e) => e.type === "PublishSnapshot")).toHaveLength(1);
  });

  it("a browser-closed gap resets attention, and the re-read then applies on top", () => {
    const st = started();
    const r = run(st, startup({ idleState: "idle", browserFocused: true }), T0 + 9 * MIN);
    const next = valid(r);
    expect(next.awayMs).toBeGreaterThan(0);
    expect(next.attention).toBe("IDLE");
    expect(next.attentionSince).toBe(T0 + 9 * MIN); // not back into the gap
  });
});

describe("D-035: session.start derives from the re-read signals", () => {
  const startWith = (signals: Partial<AttentionSignals>, at = T0): ActiveState =>
    valid(run(null, { kind: "command", command: { type: "session.start", payload: { draft: draft() } }, signals }, at));

  it("a session begun on an already-idle machine stores idle, not active", () => {
    const st = startWith({ idleState: "idle", browserFocused: true });
    expect([st.idleState, st.browserFocused, st.attention, st.attentionSince]).toEqual(["idle", true, "IDLE", T0]);
  });

  it("a locked screen at start wins over focus, and an unfocused browser is carried too", () => {
    expect(startWith({ idleState: "locked", browserFocused: true }).attention).toBe("LOCKED");
    expect(startWith({ idleState: "active", browserFocused: false }).attention).toBe("BROWSER_UNFOCUSED");
  });

  it("absent, partial or nonsense signals fall back to the defaults (a failed read never blocks a start)", () => {
    for (const signals of [
      undefined,
      {},
      { idleState: "asleep" as unknown as AttentionSignals["idleState"] },
      { browserFocused: "yes" as unknown as boolean },
    ]) {
      const st = valid(
        run(
          null,
          {
            kind: "command",
            command: { type: "session.start", payload: { draft: draft() } },
            ...(signals !== undefined && { signals }),
          },
          T0,
        ),
      );
      expect([st.idleState, st.browserFocused, st.attention], JSON.stringify(signals)).toEqual([
        "active",
        true,
        "ACTIVE_INPUT",
      ]);
    }
  });

  it("the signals are ignored for every other command", () => {
    const st = withOpenSegment();
    const paused = valid(
      run(
        st,
        { kind: "command", command: { type: "session.pause", payload: {} }, signals: { idleState: "idle" } },
        T0 + 2 * MIN,
      ),
    );
    expect([paused.idleState, paused.attention]).toEqual(["active", "ACTIVE_INPUT"]);
  });

  it("an idle start still auto-pauses after 30 minutes, timed from the start", () => {
    const st = startWith({ idleState: "idle", browserFocused: true });
    expect(valid(run(st, { kind: "tick" }, T0 + 29 * MIN)).session.state).toBe("ACTIVE");
    const paused = valid(run(st, { kind: "tick" }, T0 + 30 * MIN));
    expect(paused.session.state).toBe("PAUSED");
    expect(paused.session.pauses).toEqual([{ from: T0, kind: "auto_absent" }]);
  });
});

describe("D-035: a pause closes the open segment", () => {
  const closes = (fx: Effect[]) => fx.flatMap((e) => (e.type === "CloseSegment" ? [e] : []));

  it("closes it and clears `current` on all three pause routes", () => {
    const routes: Array<[string, (st: ActiveState) => ReturnType<typeof run>, string]> = [
      ["session.pause", (st) => run(st, cmd("session.pause"), T0 + 3 * MIN), "PAUSED"],
      ["break.start", (st) => run(st, cmd("break.start", { minutes: 5 }), T0 + 3 * MIN), "ON_BREAK"],
      [
        "auto_absent",
        (st) => {
          const locked = valid(run(st, idle("locked", T0 + 3 * MIN), T0 + 3 * MIN));
          return run(locked, { kind: "tick" }, T0 + 13 * MIN);
        },
        "PAUSED",
      ],
    ];
    for (const [name, go, state] of routes) {
      const open = withOpenSegment(); // seq 0, since T0 + 1 min
      const r = go(open);
      const next = valid(r);
      expect(next.session.state, name).toBe(state);
      expect(next.current, name).toBeUndefined();
      const list = closes(r.effects);
      expect(list, name).toHaveLength(1);
      expect(list[0]?.seq, name).toBe(name === "auto_absent" ? 1 : 0);
      // No row is left open across the absence: the pause appends nothing, it only closes.
      expect(appended(r.effects), name).toHaveLength(0);
    }
  });

  it("an observation queued before a pause cannot open a row inside it (review minor)", () => {
    // The floor on an observation's time is the latest of the session's start, the open
    // row's start, the last RELEVANT sighting and the end of the last pause. A context
    // change that was queued before a pause and delivered after the resume carries its
    // own old timestamp; without the last two terms it opened a row back inside the
    // pause, which is exactly what D-036 C2 forbids.
    const open = withOpenSegment(); // a row since T0 + 1 min, lastRelevant at T0 + 1 min
    const paused = valid(run(open, cmd("session.pause"), T0 + 5 * MIN));
    const back = valid(run(paused, cmd("session.resume"), T0 + 20 * MIN));
    const r = run(back, obs({ at: T0 + 2 * MIN, tabId: 9 }), T0 + 21 * MIN);
    const rows = appended(r.effects);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.start).toBe(T0 + 20 * MIN); // the resume, not the stale timestamp
    const pause = valid(r).session.pauses.at(-1);
    expect(rows[0]?.start).toBeGreaterThanOrEqual(pause?.to ?? 0);
    expect(valid(r).lastRelevant?.at).toBe(T0 + 20 * MIN);
  });

  it("the close is at the pause's own start, never before the segment opened", () => {
    const open = withOpenSegment();
    const r = run(open, cmd("session.pause"), T0 + 5 * MIN);
    expect(closes(r.effects)[0]?.end).toBe(T0 + 5 * MIN);
    // An absence auto-pause closes at attentionSince, the moment the absence began.
    const locked = valid(run(open, idle("locked", T0 + 2 * MIN), T0 + 2 * MIN));
    const auto = run(locked, { kind: "tick" }, T0 + 12 * MIN);
    expect(closes(auto.effects)[0]).toMatchObject({ seq: 1, end: T0 + 2 * MIN });
  });

  it("nothing is closed when no segment is open", () => {
    expect(closes(run(started(), cmd("session.pause"), T0 + MIN).effects)).toEqual([]);
    expect(closes(run(started(), cmd("break.start", { minutes: 5 }), T0 + MIN).effects)).toEqual([]);
  });

  it("the close comes before the alarms and the presentation", () => {
    const r = run(withOpenSegment(), cmd("session.pause"), T0 + 3 * MIN);
    expect(r.effects[0]?.type).toBe("CloseSegment");
  });

  it("at the cap the held row is still closed (it is a real stored row)", () => {
    const cap = 2;
    let st = started();
    for (let i = 0; i < cap + 1; i++) {
      st = valid(run(st, obs({ tabId: 10 + i, at: T0 + (i + 1) * MIN }), T0 + (i + 1) * MIN, { segmentCap: cap }));
    }
    expect(st.current?.segmentSeq).toBe(cap - 1);
    const r = run(st, cmd("session.pause"), T0 + 9 * MIN, { segmentCap: cap });
    expect(closes(r.effects)).toEqual([
      { type: "CloseSegment", sessionId: st.session.id, seq: cap - 1, end: T0 + 9 * MIN },
    ]);
    expect(valid(r).segSeq).toBe(cap - 1);
  });

  it("returning to ACTIVE leaves `current` empty, so the next observation opens a new segment", () => {
    const routes: Array<[SessionInput, SessionInput]> = [
      [cmd("session.pause"), cmd("session.resume")],
      [cmd("break.start", { minutes: 5 }), cmd("break.end")],
    ];
    for (const [pause, back] of routes) {
      const paused = valid(run(withOpenSegment(), pause, T0 + 3 * MIN));
      const active = valid(run(paused, back, T0 + 5 * MIN));
      expect(active.session.state).toBe("ACTIVE");
      expect(active.current).toBeUndefined();
      // The shell resolves once on the transition to ACTIVE (D-032 M5), and that
      // observation may be a different page than before the break.
      const r = run(active, obs({ tabId: 9, host: "other.example.com", at: T0 + 5 * MIN }), T0 + 5 * MIN);
      const opened = appended(r.effects);
      expect(opened).toHaveLength(1);
      expect(opened[0]).toMatchObject({ seq: 1, start: T0 + 5 * MIN, host: "other.example.com" });
      expect(closes(r.effects)).toEqual([]); // nothing was open to close
    }
  });

  it("the continue route clears it too, and the segment never spans the absence", () => {
    const locked = valid(run(withOpenSegment(), idle("locked", T0 + 2 * MIN), T0 + 2 * MIN));
    const away = valid(run(locked, { kind: "tick" }, T0 + 13 * MIN));
    expect(away.current).toBeUndefined();
    const back = valid(run(away, cmd("session.continue"), T0 + 20 * MIN));
    expect(back.current).toBeUndefined();
    expect([back.idleState, back.browserFocused, back.attention]).toEqual(["active", true, "ACTIVE_INPUT"]);
  });

  it("D-036 C2: a browser-closed gap that auto-pauses at Startup closes the row at lastSeenAt", () => {
    const open = withOpenSegment();
    expect(open.lastSeenAt).toBe(T0 + MIN);
    const r = run(open, { kind: "startup" }, T0 + 30 * MIN);
    const next = valid(r);
    expect(next.session.state).toBe("PAUSED");
    expect(next.current).toBeUndefined();
    // The `end` is the point: closing at `now` credited the whole 29-minute gap to
    // docs.example.com *and* counted it in awayMs — the same minutes in two tiers.
    expect(closes(r.effects)).toEqual([{ type: "CloseSegment", sessionId: open.session.id, seq: 0, end: T0 + MIN }]);
    expect(next.awayMs).toBe(29 * MIN);
  });

  it("D-036 C2: a gap under 10 minutes closes the row too, and does not pause", () => {
    const open = withOpenSegment();
    const r = run(open, { kind: "startup" }, T0 + 6 * MIN);
    const next = valid(r);
    // This branch never implemented ARCHITECTURE §4 step 6 at all: the session stays
    // ACTIVE, so the row stayed open and swallowed the five minutes Chrome was shut.
    expect(next.session.state).toBe("ACTIVE");
    expect(next.current).toBeUndefined();
    expect(closes(r.effects)).toEqual([{ type: "CloseSegment", sessionId: open.session.id, seq: 0, end: T0 + MIN }]);
    expect(next.awayMs).toBe(5 * MIN);
  });

  it("D-036 C2 (property): a stored segment never overlaps a pause or a browser-closed gap", () => {
    // A deterministic pseudo-random walk over every input that can open, close or
    // straddle a segment. The invariant is the one both C2 bugs broke: the raw tier and
    // the session tier partition the same wall clock, so a segment's milliseconds can
    // be claimed by nothing else. Closing an open row at `now` after a 40-minute gap
    // credited those minutes to a host *and* counted them in `awayMs`.
    // xorshift32, not an LCG: the low bits of a power-of-two LCG cycle with a period of
    // at most the modulus, and `% 8` on them generated no `startup` input at all — the
    // walk looked thorough and explored a third of the input space.
    let seed = 20_261_224;
    const next = (n: number): number => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      seed |= 0;
      return Math.abs(seed) % n;
    };
    const overlaps = (a: [number, number], b: [number, number]): boolean =>
      Math.min(a[1], b[1]) - Math.max(a[0], b[0]) > 0;
    let rounds = 0;
    let checkedSegments = 0;
    let checkedGaps = 0;
    let gapRounds = 0;
    for (let round = 0; round < 200; round++) {
      let st: ActiveState | null = started();
      let at = T0;
      const starts = new Map<number, number>();
      const ends = new Map<number, number>();
      /** Browser-closed gaps, taken from the jump in awayMs the Startup records. */
      const gaps: Array<[number, number]> = [];
      for (let step = 0; step < 16 && st !== null; step++) {
        // A paused session that is never resumed explores nothing, so half the time the
        // walk brings it back by whichever route its state allows.
        if (st.session.state !== "ACTIVE" && next(2) === 0) {
          at += (1 + next(6)) * MIN;
          const back =
            st.session.state === "ON_BREAK"
              ? cmd("break.end")
              : st.session.awaitingContinue === true
                ? cmd("session.continue")
                : cmd("session.resume");
          const r0 = run(st, back, at);
          for (const seg of appended(r0.effects)) starts.set(seg.seq, seg.start);
          for (const c of closes(r0.effects)) ends.set(c.seq, c.end);
          if (r0.state === null) {
            st = null;
            break;
          }
          if (r0.error === undefined) st = valid(r0);
        }
        const before = st;
        at += (1 + next(12)) * MIN;
        const pick = next(8);
        const input: SessionInput =
          pick === 0
            ? obs({ tabId: 10 + next(3), host: `h${next(3)}.example.com`, at })
            : pick === 1
              ? idle(IDLE_STATES[next(3)] ?? "active", at)
              : pick === 2
                ? focus(next(2) === 0, at)
                : pick === 3
                  ? { kind: "tick" }
                  : pick === 4
                    ? cmd(st.session.state === "ACTIVE" ? "session.pause" : "session.resume")
                    : pick === 5
                      ? cmd(st.session.state === "ACTIVE" ? "break.start" : "session.continue", { minutes: 5 })
                      : pick === 6
                        ? { kind: "startup" }
                        : {
                            kind: "startup",
                            idleState: IDLE_STATES[next(3)] ?? "active",
                            browserFocused: next(2) === 0,
                          };
        const r = run(st, input, at);
        for (const seg of appended(r.effects)) starts.set(seg.seq, seg.start);
        for (const c of closes(r.effects)) ends.set(c.seq, c.end);
        if (r.state !== null && r.error === undefined) {
          const after = valid(r);
          if (after.awayMs > before.awayMs) gaps.push([before.lastSeenAt, at]);
          st = after;
        } else if (r.state === null) st = null;
      }
      const closedRows: Array<[number, number]> = [];
      for (const [seq, end] of ends) {
        const start = starts.get(seq);
        if (start === undefined) continue;
        expect(end).toBeGreaterThanOrEqual(start);
        closedRows.push([start, end]);
      }
      const pauses = (st?.session.pauses ?? []).map((p): [number, number] => [p.from, p.to ?? at]);
      for (const row of closedRows) {
        checkedSegments += 1;
        for (const gap of gaps) {
          checkedGaps += 1;
          expect(overlaps(row, gap)).toBe(false);
        }
        for (const pause of pauses) expect(overlaps(row, pause)).toBe(false);
        for (const other of closedRows) if (other !== row) expect(overlaps(row, other)).toBe(false);
      }
      if (gaps.length > 0) gapRounds += 1;
      rounds += 1;
    }
    // The walk must actually have produced the situations it claims to check.
    expect(rounds).toBe(200);
    expect(checkedSegments).toBeGreaterThan(100);
    expect(checkedGaps).toBeGreaterThan(50);
    expect(gapRounds).toBeGreaterThan(50);
  });
});

describe("validators: DATA_MODEL v1.6", () => {
  const errs = (v: unknown): string[] => {
    const r = validateActiveState(v);
    return r.ok ? [] : r.errors;
  };

  it("accepts the two new fields and rejects bad values", () => {
    const st = started();
    expect(errs(st)).toEqual([]);
    expect(errs({ ...st, idleState: "asleep" })).toContain("active.idleState:not_allowed_value");
    expect(errs({ ...st, browserFocused: "yes" })).toContain("active.browserFocused:not_boolean");
    expect(errs({ ...st, browserFocused: 1 })).toContain("active.browserFocused:not_boolean");
  });

  it("rejects an old-shaped (v1.5) record that has neither field", () => {
    const old: Record<string, unknown> = { ...started() };
    delete old.idleState;
    delete old.browserFocused;
    const e = errs(old);
    expect(e).toContain("active.idleState:missing");
    expect(e).toContain("active.browserFocused:missing");
  });

  it("rejects a stored attention that is not the derived one (one derivation, nowhere else)", () => {
    const st = started();
    expect(errs({ ...st, attention: "IDLE" })).toContain("active.attention:not_derived");
    expect(errs({ ...st, idleState: "locked" })).toContain("active.attention:not_derived");
    expect(errs({ ...st, browserFocused: false })).toContain("active.attention:not_derived");
    expect(errs({ ...st, idleState: "locked", attention: "LOCKED", absentSince: st.session.startedAt })).toEqual([]);
  });

  it("every state the reducer produces for every signal pair validates", () => {
    for (const idleState of IDLE_STATES) {
      for (const browserFocused of [true, false]) {
        const signals: AttentionSignals = { idleState, browserFocused };
        const st = valid(run(started(), focus(browserFocused, T0 + MIN), T0 + MIN));
        const next = valid(run(st, idle(idleState, T0 + 2 * MIN), T0 + 2 * MIN));
        expect(next.attention, `${idleState}/${String(browserFocused)}`).toBe(deriveAttention(signals));
      }
    }
  });
});

// D-036 M2: `absentSince` — the absence clock, separate from `attentionSince`.
describe("absentSince (DATA_MODEL v1.7)", () => {
  it("starts with the absence, survives a change of severity, and clears on return", () => {
    const st = started();
    expect(st.absentSince).toBeUndefined();
    const idled = valid(run(st, idle("idle", T0 + MIN), T0 + MIN));
    expect(idled.absentSince).toBe(T0 + MIN);
    expect(idled.attentionSince).toBe(T0 + MIN);
    // idle → locked is still one absence: the clock does not move, the display does.
    const locked = valid(run(idled, idle("locked", T0 + 3 * MIN), T0 + 3 * MIN));
    expect(locked.absentSince).toBe(T0 + MIN);
    expect(locked.attentionSince).toBe(T0 + 3 * MIN);
    // And back the other way.
    const unlocked = valid(run(locked, idle("idle", T0 + 4 * MIN), T0 + 4 * MIN));
    expect(unlocked.absentSince).toBe(T0 + MIN);
    // Returning clears it, and so does merely losing the window — the user is there.
    const back = valid(run(locked, idle("active", T0 + 5 * MIN), T0 + 5 * MIN));
    expect(back.absentSince).toBeUndefined();
    const away = valid(run(locked, focus(false, T0 + 5 * MIN), T0 + 5 * MIN));
    expect(away.attention).toBe("LOCKED");
    expect(away.absentSince).toBe(T0 + MIN);
    const unfocused = valid(run(back, focus(false, T0 + 6 * MIN), T0 + 6 * MIN));
    expect(unfocused.attention).toBe("BROWSER_UNFOCUSED");
    expect(unfocused.absentSince).toBeUndefined();
  });

  it("a new absence after a return starts a new clock", () => {
    const first = valid(run(started(), idle("idle", T0 + MIN), T0 + MIN));
    const back = valid(run(first, idle("active", T0 + 2 * MIN), T0 + 2 * MIN));
    const second = valid(run(back, idle("idle", T0 + 3 * MIN), T0 + 3 * MIN));
    expect(second.absentSince).toBe(T0 + 3 * MIN);
  });

  it("locking a screen that has been idle for 25 minutes auto-pauses at once", () => {
    // The consequence the architect asked to be tested. The absence began at T0+1, so
    // by the time the screen locks the 10-minute LOCKED rule is long since met.
    const idled = valid(run(started(), idle("idle", T0 + MIN), T0 + MIN));
    const r = run(idled, idle("locked", T0 + 26 * MIN), T0 + 26 * MIN);
    const next = valid(r);
    expect(next.session.state).toBe("PAUSED");
    expect(next.session.pauses).toEqual([{ from: T0 + MIN, kind: "auto_absent" }]);
    // 25 of the 26 minutes were absence, so almost nothing counts as session time.
    expect(next.absentSince).toBe(T0 + MIN);
  });

  it("every route back to ACTIVE clears the clock", () => {
    // The auto-pause route awaits a continue (D-023), so that is the command it takes.
    const away = valid(run(withOpenSegment(), idle("locked", T0 + 2 * MIN), T0 + 2 * MIN));
    const autoPaused = valid(run(away, { kind: "tick" }, T0 + 13 * MIN));
    expect(autoPaused.session.state).toBe("PAUSED");
    expect(autoPaused.absentSince).toBe(T0 + 2 * MIN);
    const continued = valid(run(autoPaused, cmd("session.continue"), T0 + 14 * MIN));
    expect(continued.absentSince).toBeUndefined();
    expect(continued.attention).toBe("ACTIVE_INPUT");
    // A hand pause and a break both come back through `backToActive` as well.
    const idled = valid(run(withOpenSegment(), idle("idle", T0 + 2 * MIN), T0 + 2 * MIN));
    for (const [pause, back] of [
      [cmd("session.pause"), cmd("session.resume")],
      [cmd("break.start", { minutes: 5 }), cmd("break.end")],
    ] as Array<[SessionInput, SessionInput]>) {
      const paused = valid(run(idled, pause, T0 + 3 * MIN));
      expect(paused.absentSince).toBe(T0 + 2 * MIN);
      const active = valid(run(paused, back, T0 + 4 * MIN));
      expect(active.absentSince).toBeUndefined();
      expect(active.attention).toBe("ACTIVE_INPUT");
    }
  });

  it("D-036 N2: the pause's `from` is floored at the open segment's start", () => {
    // The absence clock may be back-dated behind the open segment (a title update or a
    // prerender swap can open one after the last real input). The pause interval must
    // not reach back into the row's time, or the raw and session tiers overlap.
    const idled = valid(run(started(), idle("idle", T0 + MIN), T0 + MIN));
    const open = valid(run(idled, obs({ at: T0 + 5 * MIN }), T0 + 5 * MIN));
    expect(open.absentSince).toBe(T0 + MIN);
    expect(open.current?.since).toBe(T0 + 5 * MIN);
    const r = run(open, { kind: "tick" }, T0 + 40 * MIN);
    const next = valid(r);
    // The timing still uses the back-dated clock: 39 min of absence, so it fires.
    expect(next.session.state).toBe("PAUSED");
    expect(next.session.pauses).toEqual([{ from: T0 + 5 * MIN, kind: "auto_absent" }]);
    // And the row is closed at the same instant, so the two tiers meet without overlap.
    expect(closed(r.effects)).toEqual([
      { type: "CloseSegment", sessionId: open.session.id, seq: open.current?.segmentSeq ?? -1, end: T0 + 5 * MIN },
    ]);
  });
});

// D-036 N1: D-023's rule (the continue prompt follows the RAW `active` signal) applied
// to the startup re-read.
describe("the continue prompt on a startup re-read", () => {
  function awaitingContinue(): ActiveState {
    const away = valid(run(started(), idle("locked", T0 + MIN), T0 + MIN));
    const paused = valid(run(away, { kind: "tick" }, T0 + 12 * MIN));
    expect(paused.session.state).toBe("PAUSED");
    expect(paused.session.awaitingContinue).toBe(true);
    // Clear the prompt that the auto-pause itself did not send (it sends none).
    expect(paused.notified.continuePrompt).toBeUndefined();
    return paused;
  }

  it("fires once when the re-read reports an active machine", () => {
    const st = awaitingContinue();
    const r = run(st, { kind: "startup", idleState: "active", browserFocused: true }, T0 + 20 * MIN);
    const next = valid(r);
    expect(next.notified.continuePrompt).toBe(T0 + 20 * MIN);
    expect(r.effects.filter((e) => e.type === "ShowNotification")).toHaveLength(1);
    // Once only: a second wake on the same still-active machine says nothing.
    const again = run(next, { kind: "startup", idleState: "active" }, T0 + 21 * MIN);
    expect(again.effects.filter((e) => e.type === "ShowNotification")).toEqual([]);
  });

  it("says nothing when the machine is still away, or when there is nothing to continue", () => {
    const st = awaitingContinue();
    const stillAway = run(st, { kind: "startup", idleState: "locked" }, T0 + 20 * MIN);
    expect(stillAway.effects.filter((e) => e.type === "ShowNotification")).toEqual([]);
    expect(valid(stillAway).notified.continuePrompt).toBeUndefined();
    // A plain pause is not awaiting a continue.
    const plain = valid(run(withOpenSegment(), cmd("session.pause"), T0 + 2 * MIN));
    const r = run(plain, { kind: "startup", idleState: "active" }, T0 + 3 * MIN);
    expect(r.effects.filter((e) => e.type === "ShowNotification")).toEqual([]);
  });
});
