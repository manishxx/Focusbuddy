// DRIFT_SPEC §6 and §6.1: the summary is built from the segments, the ENDING close
// puts the last stretch in it, and a session whose pages were all private says so.
// AC-14, AC-19, AC-23's neighbours and D-045.
import { describe, expect, it } from "vitest";
import type { Classification } from "../../../src/core/observation";
import { buildSessionRecord, mostlyPrivate, RELEVANT_HOSTS_MAX } from "../../../src/core/session/summary";
import type { Effect, ReduceContext, SessionInput } from "../../../src/core/session/types";
import { validateSessionRecord } from "../../../src/core/storage/validate";
import type { ActiveState, RelevanceClass, Segment } from "../../../src/core/types";
import { cmd, MIN, run, started, T0, valid } from "./helpers";

const seg = (over: Partial<Segment> & { start: number }): Segment => ({
  sessionId: "s1",
  seq: 0,
  class: "RELEVANT",
  reason: "allowed_host",
  attention: "ACTIVE_INPUT",
  ...over,
});

/** A state whose session simply ran from T0 with no pauses. */
function plain(over: Partial<ActiveState> = {}): ActiveState {
  return { ...started(T0, { plannedMin: 60 }), ...over };
}

const summaryOf = (segments: Segment[], state = plain(), end = T0 + 60 * MIN) =>
  buildSessionRecord(state, "user_stop", end, segments).summary;

describe("§6: every minute comes from a segment", () => {
  it("splits time by class, and the record validates (AC-14)", () => {
    const s = summaryOf([
      seg({ seq: 0, start: T0, end: T0 + 10 * MIN, host: "docs.example.com" }),
      seg({
        seq: 1,
        start: T0 + 10 * MIN,
        end: T0 + 15 * MIN,
        class: "LIKELY_IRRELEVANT",
        reason: "distraction_rule",
        host: "fun.example.com",
      }),
      seg({
        seq: 2,
        start: T0 + 15 * MIN,
        end: T0 + 18 * MIN,
        class: "UNCERTAIN",
        reason: "mixed_use_no_match",
        host: "mixed.example.com",
      }),
      seg({ seq: 3, start: T0 + 18 * MIN, end: T0 + 20 * MIN, class: "EXCLUDED", reason: "excluded" }),
    ]);
    expect(s).toMatchObject({
      focusedMin: 10,
      driftMin: 5,
      uncertainMin: 3,
      excludedMin: 2,
      idleMin: 0,
      relevantHosts: [{ host: "docs.example.com", minutes: 10 }],
      otherMinutes: 10,
    });
    const rec = buildSessionRecord(plain(), "user_stop", T0 + 60 * MIN, []);
    expect(validateSessionRecord(rec).ok).toBe(true);
  });

  it("AC-19: idle and locked time is reported separately, not in its class bucket", () => {
    const s = summaryOf([
      seg({ seq: 0, start: T0, end: T0 + 5 * MIN, host: "docs.example.com" }),
      seg({ seq: 1, start: T0 + 5 * MIN, end: T0 + 9 * MIN, attention: "IDLE", host: "docs.example.com" }),
      seg({
        seq: 2,
        start: T0 + 9 * MIN,
        end: T0 + 12 * MIN,
        attention: "LOCKED",
        class: "LIKELY_IRRELEVANT",
        reason: "distraction_rule",
        host: "fun.example.com",
      }),
    ]);
    expect(s.idleMin).toBe(7);
    expect(s.focusedMin).toBe(5); // the idle stretch is not focused time
    expect(s.driftMin).toBe(0); // and the locked stretch is not drift
    expect(s.relevantHosts).toEqual([{ host: "docs.example.com", minutes: 5 }]);
  });

  it("BROWSER_UNFOCUSED is not idle: the user is at the machine", () => {
    const s = summaryOf([
      seg({ seq: 0, start: T0, end: T0 + 6 * MIN, attention: "BROWSER_UNFOCUSED", host: "docs.example.com" }),
    ]);
    expect(s.idleMin).toBe(0);
    expect(s.focusedMin).toBe(6);
  });

  it("AWAY time is counted once, in awayMin, never twice", () => {
    const state = plain({ awayMs: 8 * MIN });
    const s = summaryOf(
      [seg({ seq: 0, start: T0, end: T0 + 8 * MIN, attention: "AWAY", host: "docs.example.com" })],
      state,
    );
    expect(s.awayMin).toBe(8);
    expect(s.focusedMin).toBe(0);
    expect(s.otherMinutes).toBe(0);
  });

  it("an open segment is counted to the session's end, and rows are clamped to the session", () => {
    const s = summaryOf([
      seg({ seq: 0, start: T0 - 10 * MIN, end: T0 + 5 * MIN, host: "docs.example.com" }), // starts before
      seg({ seq: 1, start: T0 + 50 * MIN, host: "docs.example.com" }), // never closed
      seg({ seq: 2, start: T0 + 90 * MIN, end: T0 + 95 * MIN, host: "late.example.com" }), // after the end
    ]);
    expect(s.focusedMin).toBe(15); // 5 + 10, and nothing from the row after the end
    expect(s.relevantHosts).toEqual([{ host: "docs.example.com", minutes: 15 }]);
  });

  it("an unclosed row stops where the next row begins, so no minute is counted twice (M1)", () => {
    // The bug this pins: the first row never closed, so both rows ran to the session's
    // end and a 60-minute session reported 110 focused minutes.
    const s = summaryOf([
      seg({ seq: 0, start: T0 + 10 * MIN, host: "docs.example.com" }), // never closed
      seg({ seq: 1, start: T0 + 20 * MIN, end: T0 + 60 * MIN, host: "more.example.com" }),
    ]);
    expect(s.focusedMin).toBe(50); // 10 + 40, not 50 + 40
    expect(s.focusedMin).toBeLessThanOrEqual(60); // the session's own length
    expect(s.relevantHosts).toEqual([
      { host: "more.example.com", minutes: 40 },
      { host: "docs.example.com", minutes: 10 },
    ]);
  });

  it("rows out of order are put in session order before they are clamped", () => {
    const s = summaryOf([
      seg({ seq: 1, start: T0 + 20 * MIN, end: T0 + 30 * MIN, host: "b.example.com" }),
      seg({ seq: 0, start: T0, host: "a.example.com" }), // unclosed, and listed second
    ]);
    expect(s.focusedMin).toBe(30); // 20 for a, 10 for b
  });

  it("ignores rows belonging to another session", () => {
    const s = summaryOf([
      seg({ seq: 0, start: T0, end: T0 + 4 * MIN, host: "docs.example.com" }),
      seg({ sessionId: "other", seq: 0, start: T0, end: T0 + 30 * MIN, host: "docs.example.com" }),
    ]);
    expect(s.focusedMin).toBe(4);
  });

  it("relevantHosts holds the top ten by time, hosts only, and drops sub-minute ones", () => {
    // End to end, never overlapping: that is what the reducer writes, and since review
    // M1 a row is clamped at the next row's start, so an overlapping fixture would be
    // measuring the clamp rather than the ranking. h0 gets 6 min, h11 gets 30 s.
    const rows: Segment[] = [];
    let at = T0;
    for (let i = 0; i < 12; i++) {
      const ms = (12 - i) * 30_000;
      rows.push(seg({ seq: i, start: at, end: at + ms, host: `h${i}.example.com` }));
      at += ms;
    }
    // Plus a host with twenty seconds, which would otherwise be listed as "0 min".
    rows.push(seg({ seq: 99, start: at, end: at + 20_000, host: "blink.example.com" }));
    const s = summaryOf(rows);
    expect(s.relevantHosts).toHaveLength(RELEVANT_HOSTS_MAX);
    expect(s.relevantHosts[0]).toEqual({ host: "h0.example.com", minutes: 6 });
    expect(s.relevantHosts.map((h) => h.host)).not.toContain("blink.example.com");
    expect(s.relevantHosts.map((h) => h.host)).not.toContain("h11.example.com");
  });

  it("hostless RELEVANT time (a private window) is focused time with no host", () => {
    const s = summaryOf([seg({ seq: 0, start: T0, end: T0 + 7 * MIN, reason: "ephemeral" })]);
    expect(s.focusedMin).toBe(7);
    expect(s.relevantHosts).toEqual([]);
  });

  it("the counters are read from the state, absent as 0 (§5)", () => {
    expect(summaryOf([]).driftEpisodes).toBe(0);
    expect(summaryOf([]).recoveries).toBe(0);
    const s = summaryOf([], plain({ driftEpisodes: 3, recoveries: 2 }));
    expect(s).toMatchObject({ driftEpisodes: 3, recoveries: 2, interventions: 0, responses: {} });
  });
});

describe("§6.1 the summary never says the user did nothing (D-045)", () => {
  const privateSummary = (excludedMin: number, focusedMin: number) => ({
    focusedMin,
    driftMin: 0,
    uncertainMin: 0,
    excludedMin,
    idleMin: 0,
  });

  it("a session whose pages were all private reports the time as excluded", () => {
    const s = summaryOf([seg({ seq: 0, start: T0, end: T0 + 40 * MIN, class: "EXCLUDED", reason: "excluded" })]);
    expect(s).toMatchObject({ excludedMin: 40, focusedMin: 0, relevantHosts: [] });
    expect(mostlyPrivate(s)).toBe(true);
  });

  it("the threshold is a fifth of recorded time, inclusive", () => {
    expect(mostlyPrivate(privateSummary(20, 80))).toBe(true); // exactly a fifth
    expect(mostlyPrivate(privateSummary(19, 81))).toBe(false);
    expect(mostlyPrivate(privateSummary(50, 50))).toBe(true);
  });

  it("a session with nothing recorded is not 'mostly private'", () => {
    expect(mostlyPrivate(privateSummary(0, 0))).toBe(false);
    expect(mostlyPrivate(summaryOf([]))).toBe(false);
  });

  it("idle time is not in the denominator: ten private minutes in an idle hour still count (M3)", () => {
    // The case §6.1 was written for, which the first threshold abandoned: ten minutes
    // on a health or legal site, fifty minutes idle. With idle in the denominator this
    // was false and the summary went back to "about 0 min was on task".
    expect(mostlyPrivate({ focusedMin: 0, driftMin: 0, uncertainMin: 0, excludedMin: 10, idleMin: 50 })).toBe(true);
  });

  it("no focused time at all with any excluded time is enough on its own (M3)", () => {
    expect(mostlyPrivate({ focusedMin: 0, driftMin: 40, uncertainMin: 40, excludedMin: 1, idleMin: 0 })).toBe(true);
    // Still false when there is nothing excluded to explain: that is an honest zero.
    expect(mostlyPrivate({ focusedMin: 0, driftMin: 40, uncertainMin: 0, excludedMin: 0, idleMin: 0 })).toBe(false);
  });

  it("with focused time, the fifth is of attended time only", () => {
    // 20 excluded against 80 attended is the fifth exactly; the same 20 against 80
    // attended does not become insufficient because the user was also idle for an hour.
    expect(mostlyPrivate({ focusedMin: 60, driftMin: 0, uncertainMin: 0, excludedMin: 20, idleMin: 60 })).toBe(true);
    expect(mostlyPrivate({ focusedMin: 80, driftMin: 0, uncertainMin: 0, excludedMin: 19, idleMin: 60 })).toBe(false);
  });

  it("otherMinutes rounds the sum, not the parts (review minor)", () => {
    // Three half-minute buckets: each rounds to 1 on its own, but the stretch they
    // describe is a minute and a half, which reports as 2 — not 3.
    const s = summaryOf([
      seg({ seq: 0, start: T0, end: T0 + 30_000, class: "LIKELY_IRRELEVANT", reason: "distraction_rule" }),
      seg({ seq: 1, start: T0 + 30_000, end: T0 + 60_000, class: "UNCERTAIN", reason: "mixed_use_no_match" }),
      seg({ seq: 2, start: T0 + 60_000, end: T0 + 90_000, class: "EXCLUDED", reason: "excluded" }),
    ]);
    expect([s.driftMin, s.uncertainMin, s.excludedMin]).toEqual([1, 1, 1]);
    expect(s.otherMinutes).toBe(2);
  });
});

// ---- the ENDING close, through the reducer ----

const REL: Classification = { class: "RELEVANT", reason: "allowed_host", confidence: "high" };
const obsInput = (at: number, host = "docs.example.com"): SessionInput => ({
  kind: "observation",
  obs: {
    tabId: 7,
    at,
    flags: { excluded: false, internal: false, placeholder: false, ephemeral: false },
    volatile: { title: "Quarterly report" },
    host,
  },
});
const pin = (c: Classification): Partial<ReduceContext> => ({ classify: () => c });
const closes = (fx: readonly Effect[]) =>
  fx.filter((e): e is Extract<Effect, { type: "CloseSegment" }> => e.type === "CloseSegment");
const order = (fx: readonly Effect[]) => fx.map((e) => e.type);

describe("§6: ENDING closes the open segment at endedAt", () => {
  it("the last stretch of the session is in its own summary", () => {
    const st = valid(run(started(T0, { plannedMin: 30 }), obsInput(T0 + MIN), T0 + MIN, pin(REL)));
    const r = run(st, cmd("session.stop"), T0 + 25 * MIN, pin(REL));
    const ended = valid(r);
    // One close, at the end time, naming the row that was open.
    expect(closes(r.effects)).toEqual([{ type: "CloseSegment", sessionId: "s1", seq: 0, end: T0 + 25 * MIN }]);
    // And it is applied BEFORE the summary reads the segments.
    expect(order(r.effects).indexOf("CloseSegment")).toBeLessThan(order(r.effects).indexOf("BuildSummaryAndPurgeRaw"));
    expect(ended.current).toBeUndefined();
    // The summary the shell will build from the closed row: 24 of the 25 minutes.
    const s = buildSessionRecord(ended, "user_stop", T0 + 25 * MIN, [
      seg({ seq: 0, start: T0 + MIN, end: T0 + 25 * MIN, host: "docs.example.com" }),
    ]).summary;
    expect(s.focusedMin).toBe(24);
  });

  it("time up closes it at the natural end, not at `now`", () => {
    const st = valid(run(started(T0, { plannedMin: 10 }), obsInput(T0 + MIN), T0 + MIN, pin(REL)));
    // The tick arrives 40 s late (D-011's accepted tolerance).
    const r = run(st, { kind: "tick" }, T0 + 10 * MIN + 40_000, pin(REL));
    expect(closes(r.effects)).toEqual([{ type: "CloseSegment", sessionId: "s1", seq: 0, end: T0 + 10 * MIN }]);
  });

  it("nothing is closed when no segment is open", () => {
    const r = run(started(T0, { plannedMin: 30 }), cmd("session.stop"), T0 + 5 * MIN);
    expect(closes(r.effects)).toEqual([]);
  });

  it("a crash-recovery retry closes a row an earlier build left open", () => {
    const st = valid(run(started(T0, { plannedMin: 30 }), obsInput(T0 + MIN), T0 + MIN, pin(REL)));
    // A record persisted as ENDING with `current` still set: what a build without the
    // §6 close would have written.
    const stuck: ActiveState = {
      ...st,
      session: { ...st.session, state: "ENDING", ending: { endReason: "time_up", endedAt: T0 + 20 * MIN } },
    };
    const r = run(stuck, { kind: "startup" }, T0 + 21 * MIN);
    expect(closes(r.effects)).toEqual([{ type: "CloseSegment", sessionId: "s1", seq: 0, end: T0 + 20 * MIN }]);
    expect(order(r.effects).indexOf("CloseSegment")).toBeLessThan(order(r.effects).indexOf("BuildSummaryAndPurgeRaw"));
  });

  it("across a browser-closed gap the row ends at lastSeenAt, not inside the gap (D-036 C2)", () => {
    const st = valid(run(started(T0, { plannedMin: 10 }), obsInput(T0 + MIN), T0 + MIN, pin(REL)));
    // Chrome was shut at T+5 and came back an hour later; the session expired meanwhile.
    const r = run({ ...st, lastSeenAt: T0 + 5 * MIN }, { kind: "startup" }, T0 + 65 * MIN);
    const ended = valid(r);
    expect(ended.session.ending?.endReason).toBe("expired_while_closed");
    expect(closes(r.effects)).toEqual([{ type: "CloseSegment", sessionId: "s1", seq: 0, end: T0 + 5 * MIN }]);
  });
});

describe("the classes a segment can hold are the classes the summary buckets", () => {
  it("covers every RelevanceClass", () => {
    const classes: RelevanceClass[] = ["RELEVANT", "UNCERTAIN", "LIKELY_IRRELEVANT", "EXCLUDED"];
    const rows = classes.map((cls, i) =>
      seg({
        seq: i,
        start: T0 + i * MIN,
        end: T0 + (i + 1) * MIN,
        class: cls,
        reason: cls === "EXCLUDED" ? "excluded" : "allowed_host",
        ...(cls === "EXCLUDED" ? {} : { host: "h.example.com" }),
      }),
    );
    const s = summaryOf(rows);
    expect(s.focusedMin + s.uncertainMin + s.driftMin + s.excludedMin).toBe(4);
  });
});
