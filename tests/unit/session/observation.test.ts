// OBSERVATION_SPEC §3.3: the reducer's observation() branch — segments, invariant 2,
// lastRelevant, and the states that record nothing.
import { describe, expect, it } from "vitest";
import type { Classification, Observation } from "../../../src/core/observation";
import type { Effect, SessionInput } from "../../../src/core/session/types";
import type { ActiveState, Segment } from "../../../src/core/types";
import { SEGMENT_CAP } from "../../../src/core/storage/limits";
import { validateSegment } from "../../../src/core/storage/validate";
import { cmd, MIN, run, started, T0, valid } from "./helpers";

/** `host: undefined` must be writable in a test, which exactOptionalPropertyTypes forbids. */
type ObsOver = Partial<Omit<Observation, "host">> & { host?: string | undefined };

const obs = (over: ObsOver = {}): Observation => {
  const { host, ...rest } = { host: "docs.example.com" as string | undefined, ...over };
  return {
    tabId: 7,
    at: T0 + MIN,
    flags: { excluded: false, internal: false, placeholder: false, ephemeral: false },
    // In memory only (D-028). `docs.example.com` is allowed and not mixed-use, so the
    // real classifier answers RELEVANT / allowed_host for it whatever the title is.
    volatile: { title: "Quarterly report" },
    ...rest,
    ...(host !== undefined && { host }),
  };
};

const input = (over: ObsOver = {}): SessionInput => ({ kind: "observation", obs: obs(over) });

const segments = (fx: Effect[]): Segment[] => fx.flatMap((e) => (e.type === "AppendSegment" ? [e.segment] : []));
/** D-031: closing a segment is its own effect, because `append` never overwrites a row. */
const closes = (fx: Effect[]) => fx.flatMap((e) => (e.type === "CloseSegment" ? [e] : []));

/** Every emitted segment must pass the stored-data validator (invariant 2 included). */
function validSegments(fx: Effect[]): Segment[] {
  const list = segments(fx);
  for (const s of list) {
    const v = validateSegment(s);
    if (!v.ok) throw new Error(`invalid segment: ${v.errors.join(", ")}`);
  }
  return list;
}

describe("a first observation opens a segment", () => {
  it("appends one open segment and records `current`", () => {
    const st = started();
    const r = run(st, input(), T0 + MIN);
    const next = valid(r);
    const list = validSegments(r.effects);
    expect(list).toHaveLength(1);
    expect(list[0]).toEqual({
      sessionId: st.session.id,
      seq: 0,
      start: T0 + MIN,
      class: "RELEVANT",
      reason: "allowed_host",
      attention: "ACTIVE_INPUT",
      host: "docs.example.com",
    });
    expect(next.current).toEqual({
      segmentSeq: 0,
      tabId: 7,
      host: "docs.example.com",
      class: "RELEVANT",
      reason: "allowed_host",
      since: T0 + MIN,
    });
    expect(closes(r.effects)).toEqual([]); // nothing was open before
    expect(next.segSeq).toBe(1);
  });
});

describe("same context extends, it does not open a segment", () => {
  it("no new segment, no effect, and no write before the lastSeenAt refresh", () => {
    const st = valid(run(started(), input(), T0 + MIN));
    const again = run(st, input({ at: T0 + MIN + 5_000 }), T0 + MIN + 5_000);
    expect(again.effects).toEqual([]);
    expect(again.error).toBeUndefined();
    expect(again.state).toBe(st); // the very same object: nothing to persist
  });

  it("refreshes lastSeenAt at most once a minute", () => {
    const st = valid(run(started(), input(), T0 + MIN));
    const later = valid(run(st, input({ at: T0 + 2 * MIN + 1 }), T0 + 2 * MIN + 1));
    expect(later.lastSeenAt).toBe(T0 + 2 * MIN + 1);
    expect(later.current).toEqual(st.current); // the segment did not move
    expect(later.segSeq).toBe(1);
  });

  it("a different title in the same context is still the same context (the SW-restart case)", () => {
    // After an SW restart the in-memory dedup key is gone, so the first observation
    // per tab reaches the reducer; "same context" absorbs it at the cost of one reduce.
    const st = valid(run(started(), input(), T0 + MIN));
    const r = run(st, input({ at: T0 + MIN + 10, volatile: { title: "Quarterly report (2)" } }), T0 + MIN + 10);
    expect(segments(r.effects)).toEqual([]);
  });
});

describe("a new context closes the open segment and opens the next", () => {
  it("a CloseSegment for the old one, then an AppendSegment for the new one (D-031)", () => {
    const st0 = started();
    const st = valid(run(st0, input(), T0 + MIN));
    const r = run(st, input({ tabId: 9, host: "other.example", at: T0 + 3 * MIN }), T0 + 3 * MIN);
    const next = valid(r);
    // D-061: the context changed, so the panel is told as well. The two storage effects
    // keep their order — close before append — and the publish comes after both.
    expect(r.effects.map((e) => e.type)).toEqual(["CloseSegment", "AppendSegment", "PublishSnapshot"]);
    expect(closes(r.effects)).toEqual([{ type: "CloseSegment", sessionId: st0.session.id, seq: 0, end: T0 + 3 * MIN }]);
    const list = validSegments(r.effects);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ seq: 1, start: T0 + 3 * MIN, host: "other.example" });
    expect(list[0]?.end).toBeUndefined();
    expect(next.current).toMatchObject({
      segmentSeq: 1,
      tabId: 9,
      host: "other.example",
      // A host nobody allowed, with a title that hits the vocabulary ("report").
      reason: "keyword",
      since: T0 + 3 * MIN,
    });
    expect(next.segSeq).toBe(2);
  });

  it("a host change on the same tab is a new context", () => {
    const st = valid(run(started(), input(), T0 + MIN));
    const r = run(st, input({ host: "other.example", at: T0 + 2 * MIN }), T0 + 2 * MIN);
    expect(closes(r.effects).map((e) => e.seq)).toEqual([0]);
    expect(segments(r.effects).map((x) => x.seq)).toEqual([1]);
  });

  it("a REASON change on the same tab, host and class is a new context (D-031)", () => {
    // AC-18's second half: a placeholder title then the real title, on an allowed
    // MIXED-USE host, where both verdicts are UNCERTAIN and only `reason` differs
    // (`placeholder` then `mixed_use_no_match`). The segment must still close, or it
    // would keep reason `placeholder` for its whole length.
    const session = started(T0, { allowedHosts: ["docs.example.com", "youtube.com"] });
    const onYouTube = { host: "youtube.com", volatile: { title: "YouTube" } };
    const st = valid(
      run(
        session,
        input({
          ...onYouTube,
          flags: { excluded: false, internal: false, placeholder: true, ephemeral: false },
        }),
        T0 + MIN,
      ),
    );
    expect(st.current).toMatchObject({ class: "UNCERTAIN", reason: "placeholder" });
    const r = run(
      st,
      input({ host: "youtube.com", volatile: { title: "Some video" }, at: T0 + 2 * MIN }),
      T0 + 2 * MIN,
    );
    expect(closes(r.effects).map((e) => e.seq)).toEqual([0]);
    const list = validSegments(r.effects);
    expect(list.map((x) => [x.seq, x.class, x.reason])).toEqual([[1, "UNCERTAIN", "mixed_use_no_match"]]);
    expect(valid(r).current).toMatchObject({ segmentSeq: 1, class: "UNCERTAIN", reason: "mixed_use_no_match" });
  });

  it("a class change on the same tab is a new context", () => {
    const st = valid(run(started(), input(), T0 + MIN));
    const excluded = run(
      st,
      input({ host: undefined, flags: { excluded: true, internal: false, placeholder: false, ephemeral: false } }),
      T0 + 2 * MIN,
    );
    expect(closes(excluded.effects).map((e) => e.seq)).toEqual([0]);
    expect(segments(excluded.effects).map((x) => x.class)).toEqual(["EXCLUDED"]);
  });

  it("the closed segment never ends before it started", () => {
    const st = valid(run(started(), input({ at: T0 + 5 * MIN }), T0 + 5 * MIN));
    const r = run(st, input({ tabId: 9, host: "other.example", at: T0 }), T0 + 5 * MIN);
    expect(closes(r.effects)[0]?.end).toBe(T0 + 5 * MIN);
    expect(validSegments(r.effects)[0]?.start).toBe(T0 + 5 * MIN);
  });

  it("a non-finite obs.at falls back to the context clock", () => {
    const st = started();
    const r = run(st, input({ at: Number.NaN }), T0 + MIN);
    expect(validSegments(r.effects)[0]?.start).toBe(T0 + MIN);
  });
});

describe("invariant 2: no host when excluded, internal or ephemeral", () => {
  const cases: Array<[string, ObsOver]> = [
    ["excluded", { host: undefined, flags: { excluded: true, internal: false, placeholder: false, ephemeral: false } }],
    ["internal", { host: undefined, flags: { excluded: false, internal: true, placeholder: false, ephemeral: false } }],
    [
      "ephemeral",
      { host: undefined, flags: { excluded: false, internal: false, placeholder: false, ephemeral: true } },
    ],
  ];

  it.each(cases)("%s: the segment and `current` carry no host", (_name, over) => {
    const r = run(started(), input(over), T0 + MIN);
    const next = valid(r);
    const list = validSegments(r.effects);
    expect(list[0]?.host).toBeUndefined();
    expect(next.current?.host).toBeUndefined();
    expect(next.lastRelevant).toBeUndefined();
  });

  it("a host that slipped through the pipeline is still dropped by the reducer", () => {
    // Defence in depth: even if an excluded observation arrived WITH a host.
    const r = run(
      started(),
      input({
        host: "mail.google.com",
        flags: { excluded: true, internal: false, placeholder: false, ephemeral: false },
      }),
      T0 + MIN,
    );
    const list = validSegments(r.effects);
    expect(list[0]?.host).toBeUndefined();
    expect(JSON.stringify(r.state)).not.toContain("mail.google.com");
  });
});

describe("lastRelevant only moves on a RELEVANT, non-ephemeral observation with a host", () => {
  const relevant = (): Classification => ({ class: "RELEVANT", reason: "allowed_host", confidence: "high" });

  it("set for RELEVANT", () => {
    const next = valid(run(started(), input(), T0 + MIN, { classify: relevant }));
    expect(next.lastRelevant).toEqual({ tabId: 7, host: "docs.example.com", at: T0 + MIN });
  });

  it("not set for RELEVANT without a host, nor for an ephemeral one", () => {
    const noHost = valid(run(started(), input({ host: undefined }), T0 + MIN, { classify: relevant }));
    expect(noHost.lastRelevant).toBeUndefined();
    const eph = valid(
      run(
        started(),
        input({ host: undefined, flags: { excluded: false, internal: false, placeholder: false, ephemeral: true } }),
        T0 + MIN,
        { classify: relevant },
      ),
    );
    expect(eph.lastRelevant).toBeUndefined();
  });

  it("not set when the classifier reaches no RELEVANT verdict", () => {
    // A host nobody allowed, a title nothing recognises: step 9 (CLASSIFIER_SPEC §3).
    const next = valid(
      run(started(), input({ host: "unknown.example", volatile: { title: "Nothing here" } }), T0 + MIN),
    );
    expect(next.current).toMatchObject({ class: "LIKELY_IRRELEVANT", reason: "not_allowed_no_match" });
    expect(next.lastRelevant).toBeUndefined();
  });

  it("records exactly the class and reason the classifier returned, and nothing else", () => {
    // Day 09 could only ever produce UNCERTAIN/EXCLUDED, and this asserted that safe
    // default. Day 11 produces all four classes, so the successor assertion is that the
    // reducer stores the verdict faithfully — and never the legacy `unclassified`.
    let st: ActiveState | null = started();
    const got: Array<[string, string]> = [];
    for (const [i, over] of [
      {},
      { host: "other.example" },
      { host: "unknown.example", volatile: { title: "Nothing recognised" } },
      { host: undefined, flags: { excluded: true, internal: false, placeholder: false, ephemeral: false } },
      { host: undefined, flags: { excluded: false, internal: true, placeholder: false, ephemeral: false } },
      { host: "youtube.com", flags: { excluded: false, internal: false, placeholder: true, ephemeral: false } },
    ].entries()) {
      const r = run(st, input({ ...over, at: T0 + (i + 1) * MIN }), T0 + (i + 1) * MIN);
      got.push(...segments(r.effects).map((s) => [s.class, s.reason] as [string, string]));
      st = r.state;
    }
    expect(got).toEqual([
      ["RELEVANT", "allowed_host"],
      ["RELEVANT", "keyword"],
      ["LIKELY_IRRELEVANT", "not_allowed_no_match"],
      ["EXCLUDED", "excluded"],
      ["EXCLUDED", "internal"],
      ["UNCERTAIN", "placeholder"],
    ]);
    expect(got.map(([, reason]) => reason)).not.toContain("unclassified");
  });
});

describe("states that record nothing (the gate's second line of defence)", () => {
  it("no session", () => {
    const r = run(null, input(), T0);
    expect(r).toEqual({ state: null, effects: [] });
  });

  it("PAUSED, ON_BREAK and ENDING change nothing and set no error", () => {
    const active = started();
    const paused = valid(run(active, cmd("session.pause"), T0 + MIN));
    const onBreak = valid(run(active, cmd("break.start", { minutes: 10 }), T0 + MIN));
    const ending = valid(run(active, cmd("session.stop"), T0 + MIN));
    for (const st of [paused, onBreak, ending]) {
      const r = run(st, input({ at: T0 + 2 * MIN }), T0 + 2 * MIN);
      expect(r.state).toBe(st);
      expect(r.effects).toEqual([]);
      expect(r.error).toBeUndefined();
    }
  });

  it("an observation after the planned time ends the session instead of recording", () => {
    const st = started(T0, { plannedMin: 5 });
    const r = run(st, input({ at: T0 + 10 * MIN }), T0 + 10 * MIN);
    expect(r.state?.session.state).toBe("ENDING");
    expect(segments(r.effects)).toEqual([]);
  });
});

describe("the segment cap and seq", () => {
  it("segSeq increases one per new context below the cap", () => {
    let st: ActiveState | null = started();
    for (let i = 1; i <= 25; i++) {
      const r = run(st, input({ host: `h${i}.example`, at: T0 + i * 1_000 }), T0 + i * 1_000);
      st = valid(r);
    }
    expect(st?.segSeq).toBe(25);
    expect(st?.current?.segmentSeq).toBe(24);
  });

  // Review C1's cap ruling: at the cap the repository extends the last row instead of
  // inserting, so `segSeq` must stop there. Letting it run on made `current.segmentSeq`
  // name a row that does not exist, and every later seq-aware close would be refused.
  it(`segSeq stops at the cap - 1 and the close keeps naming the last row`, () => {
    const cap = 8;
    let st: ActiveState | null = started();
    const closedSeqs: number[] = [];
    const openedSeqs: number[] = [];
    for (let i = 1; i <= 20; i++) {
      const at = T0 + i * 1_000;
      const r = run(st, input({ host: `h${i}.example`, at }), at, { segmentCap: cap });
      closedSeqs.push(...closes(r.effects).map((e) => e.seq));
      openedSeqs.push(...segments(r.effects).map((x) => x.seq));
      st = valid(r);
    }
    expect(st?.segSeq).toBe(cap - 1);
    expect(st?.current?.segmentSeq).toBe(cap - 1);
    // Nothing beyond the cap is ever named, on either side of the pair.
    expect(Math.max(...openedSeqs)).toBe(cap - 1);
    expect(openedSeqs).toEqual([...Array(cap).keys()]);
    // The held row is opened once and never closed or re-appended: `append` refuses a
    // duplicate seq (review F7), so a new context past the cap is absorbed into it.
    expect(closedSeqs).toEqual(openedSeqs.slice(0, -1));
    expect(Math.max(...closedSeqs)).toBe(cap - 2);
    expect(openedSeqs.filter((x) => x === cap - 1)).toHaveLength(1);
  });

  it("the default cap is SEGMENT_CAP, with no context needed", () => {
    let st: ActiveState | null = started();
    // 500 ms a step keeps the whole run inside the session's 60-minute planned end.
    for (let i = 1; i <= SEGMENT_CAP + 3; i++) {
      const at = T0 + i * 500;
      st = valid(run(st, input({ host: `h${i}.example`, at }), at));
    }
    expect(st?.segSeq).toBe(SEGMENT_CAP - 1);
    expect(st?.current?.segmentSeq).toBe(SEGMENT_CAP - 1);
  });
});

// m9: the floor is the open segment's start. A clock that reports a `now` earlier than
// it (a system-clock correction, a replayed event) must not open the next segment
// before the previous one closed, which would make `end < start` on the closed row.
describe("a new segment never starts before the previous one closed (m9)", () => {
  it("clamps `at` up to the open segment's `since`, even when now is earlier", () => {
    const st = started();
    const first = valid(run(st, input({ at: T0 + 5 * MIN }), T0 + 5 * MIN));
    expect(first.current?.since).toBe(T0 + 5 * MIN);
    // The clock jumps back a minute, and the observation carries the earlier time too.
    const r = run(first, input({ tabId: 9, host: "other.example", at: T0 + 4 * MIN }), T0 + 4 * MIN);
    const next = valid(r);
    const [close] = closes(r.effects);
    const [opened] = validSegments(r.effects);
    expect(close?.end).toBe(T0 + 5 * MIN);
    expect(opened?.start).toBe(T0 + 5 * MIN);
    expect(next.current?.since).toBe(T0 + 5 * MIN);
    // The closed row can never end before it started.
    expect(close?.end).toBeGreaterThanOrEqual(first.current?.since ?? 0);
  });
});
