// DRIFT_SPEC §6 end to end: a real session, real segments in IndexedDB, and the
// SessionRecord the ENDING flow writes. The point of the test is the order — the open
// row is closed at `endedAt`, the segments are read, and only then are they purged —
// which no pure test of the builder can show.
import { describe, expect, it } from "vitest";
import type { Classification, Observation } from "../../../src/core/observation";
import type { ActiveState, Segment } from "../../../src/core/types";
import { command, engineFor, fakePorts, harness, MIN, startDraft } from "./fakes";

const SEC = 1_000;

const REL: Classification = { class: "RELEVANT", reason: "allowed_host", confidence: "high" };
const IRR: Classification = { class: "LIKELY_IRRELEVANT", reason: "distraction_rule", confidence: "high" };
const EXC: Classification = { class: "EXCLUDED", reason: "excluded", confidence: "high" };

const obs = (host: string | undefined, at: number, tabId: number): Observation => ({
  tabId,
  at,
  flags: { excluded: host === undefined, internal: false, placeholder: false, ephemeral: false },
  volatile: { title: "a page" },
  ...(host !== undefined && { host }),
});

describe("the summary is built from the stored segments", () => {
  it("AC-14 / AC-19 / §6: classes, idle time and the final open stretch", async () => {
    const h = await harness();
    const ports = fakePorts();
    let cls: Classification = REL;
    const engine = engineFor(h, ports, { classify: () => cls });
    await engine.enqueue(command("session.start", { draft: { ...startDraft.draft, plannedMin: 60 } }));

    // 10 min on an allowed site.
    h.clock.advance(SEC);
    await engine.enqueue({ kind: "observation", obs: obs("docs.example.com", h.clock.now(), 7) });
    h.clock.advance(10 * MIN);
    // 4 min on a distracting one.
    cls = IRR;
    await engine.enqueue({ kind: "observation", obs: obs("fun.example.com", h.clock.now(), 9) });
    h.clock.advance(4 * MIN);
    // 3 min on a private one (no host is stored for it: invariant 2).
    cls = EXC;
    await engine.enqueue({ kind: "observation", obs: obs(undefined, h.clock.now(), 11) });
    h.clock.advance(3 * MIN);
    // Back to work, then five minutes idle, then the session is stopped mid-page.
    cls = REL;
    await engine.enqueue({ kind: "observation", obs: obs("docs.example.com", h.clock.now(), 7) });
    h.clock.advance(2 * MIN);
    await engine.enqueue({ kind: "idle", state: "idle", at: h.clock.now() });
    h.clock.advance(5 * MIN);
    await engine.enqueue({ kind: "idle", state: "active", at: h.clock.now() });
    h.clock.advance(6 * MIN);

    const stored = await h.repos.segments?.listForSession("sess1");
    expect(stored?.length).toBeGreaterThan(4);
    // The last row is still open here: it is the session's final stretch.
    expect(stored?.at(-1)?.end).toBeUndefined();

    const endedAt = h.clock.now();
    expect(await engine.enqueue(command("session.stop"))).toEqual({ ok: true });

    const rec = await h.repos.sessions?.get("sess1");
    expect(rec?.summary).toMatchObject({
      // 10 min on the allowed site, then 6 after the idle stretch. The idle row runs
      // from the last observation because the engine back-dates an `idle` event by
      // `idleThresholdSec` (D-023 F7) and the reducer floors it at the open segment's
      // start: 7 minutes idle, and the two minutes before it are inside that row.
      focusedMin: 16,
      driftMin: 4,
      excludedMin: 3,
      idleMin: 7,
      uncertainMin: 0,
      relevantHosts: [{ host: "docs.example.com", minutes: 16 }],
      otherMinutes: 7,
    });
    // The five buckets partition the recorded time.
    const sum =
      rec === null || rec === undefined
        ? 0
        : rec.summary.focusedMin +
          rec.summary.driftMin +
          rec.summary.excludedMin +
          rec.summary.idleMin +
          rec.summary.uncertainMin;
    expect(sum).toBe(30);
    expect(rec?.endedAt).toBe(endedAt);
    // The segments really were purged afterwards, and the record survived it.
    expect(await h.repos.segments?.count("sess1")).toBe(0);
    expect(await h.repos.active.get()).toEqual({ none: true });
    h.close();
  });

  it("§6: the open row is closed in the repository at endedAt, before the purge", async () => {
    const h = await harness();
    const engine = engineFor(h, fakePorts(), { classify: () => REL });
    await engine.enqueue(command("session.start", { draft: { ...startDraft.draft, plannedMin: 60 } }));
    h.clock.advance(SEC);
    await engine.enqueue({ kind: "observation", obs: obs("docs.example.com", h.clock.now(), 7) });
    h.clock.advance(6 * MIN);
    const closes: Array<[string, number, number]> = [];
    const real = h.repos.segments!.closeSegment.bind(h.repos.segments);
    /** The rows as they stood when the summary read them, captured before the purge. */
    let readRows: Segment[] = [];
    const list = h.repos.segments!.listForSession.bind(h.repos.segments);
    h.repos.segments!.closeSegment = (id, seq, end) => {
      closes.push([id, seq, end]);
      return real(id, seq, end);
    };
    h.repos.segments!.listForSession = async (id) => {
      readRows = await list(id);
      return readRows;
    };
    const endedAt = h.clock.now();
    await engine.enqueue(command("session.stop"));
    h.repos.segments!.closeSegment = real;
    h.repos.segments!.listForSession = list;
    expect(closes).toEqual([["sess1", 0, endedAt]]);
    expect(readRows).toEqual([expect.objectContaining({ seq: 0, end: endedAt })]);
    expect((await h.repos.sessions?.get("sess1"))?.summary.focusedMin).toBe(6);
    h.close();
  });

  it("a close lost between persist and effects costs no minutes, and is recorded", async () => {
    // Belt and braces: the builder counts an un-closed row to the session's end, so a
    // refused close loses the stretch from the summary only if BOTH go wrong. The
    // refusal still earns its diag code (D-032).
    const h = await harness();
    const engine = engineFor(h, fakePorts(), { classify: () => REL });
    await engine.enqueue(command("session.start", { draft: { ...startDraft.draft, plannedMin: 60 } }));
    h.clock.advance(SEC);
    await engine.enqueue({ kind: "observation", obs: obs("docs.example.com", h.clock.now(), 7) });
    h.clock.advance(6 * MIN);
    const real = h.repos.segments!.closeSegment.bind(h.repos.segments);
    h.repos.segments!.closeSegment = () => Promise.resolve("stale");
    await engine.enqueue(command("session.stop"));
    h.repos.segments!.closeSegment = real;
    expect((await h.repos.sessions?.get("sess1"))?.summary.focusedMin).toBe(6);
    expect((await h.repos.diag.list()).map((e) => e.code)).toContain("E_FX_SEGMENT_STALE");
    h.close();
  });

  it("a session with nothing but private pages reports the time, not an empty day (§6.1)", async () => {
    const h = await harness();
    const engine = engineFor(h, fakePorts(), { classify: () => EXC });
    await engine.enqueue(command("session.start", { draft: { ...startDraft.draft, plannedMin: 60 } }));
    h.clock.advance(SEC);
    await engine.enqueue({ kind: "observation", obs: obs(undefined, h.clock.now(), 7) });
    h.clock.advance(30 * MIN);
    await engine.enqueue(command("session.stop"));
    const rec = await h.repos.sessions?.get("sess1");
    expect(rec?.summary).toMatchObject({ excludedMin: 30, focusedMin: 0, relevantHosts: [] });
    // D-028: no host, no title, nothing title-derived anywhere in the record.
    expect(JSON.stringify(rec)).not.toContain("example.com");
    expect(JSON.stringify(rec)).not.toContain("a page");
    h.close();
  });

  it("the drift counters reach the record from the state", async () => {
    const h = await harness();
    const engine = engineFor(h, fakePorts(), { classify: () => IRR });
    await engine.enqueue(command("session.start", { draft: { ...startDraft.draft, plannedMin: 60 } }));
    h.clock.advance(SEC);
    await engine.enqueue({ kind: "observation", obs: obs("fun.example.com", h.clock.now(), 9) });
    // Past the 90 s threshold: one episode.
    h.clock.advance(2 * MIN);
    await engine.enqueue({ kind: "tick" });
    const live = (await h.repos.active.get()) as { state: ActiveState };
    expect(live.state.drift.phase).toBe("DRIFTED");
    expect(live.state.driftEpisodes).toBe(1);
    await engine.enqueue(command("session.stop"));
    expect((await h.repos.sessions?.get("sess1"))?.summary).toMatchObject({ driftEpisodes: 1, recoveries: 0 });
    h.close();
  });
});
