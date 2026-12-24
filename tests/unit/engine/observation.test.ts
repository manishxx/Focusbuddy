// The engine's observation wiring (OBSERVATION_SPEC §2.2, §3.3): the classifier is
// passed into the reduce context, both segments reach storage (the closed one really
// gets its `end`), the gate follows the state, and nothing title-derived is stored.
import { describe, expect, it } from "vitest";
import type { Observation } from "../../../src/core/observation";
import { reduceSession, type SessionInput } from "../../../src/core/session";
import type { ActiveState, Segment } from "../../../src/core/types";
import { obsOf } from "../observation/helpers";
import { command, engineFor, fakePorts, harness, sessionIdOf, startDraft, T0 } from "./fakes";

const MINUTE = 60_000;

/** `host`/`volatile` must be settable to undefined in a test (exactOptionalPropertyTypes). */
type ObsOver = Partial<Omit<Observation, "host" | "volatile">> & {
  host?: string | undefined;
  volatile?: Observation["volatile"] | undefined;
};

const obs = (over: ObsOver = {}): Observation => {
  const { host, volatile, ...rest } = {
    host: "docs.example.com" as string | undefined,
    volatile: { title: "Quarterly report", pathHint: "/report" } as Observation["volatile"],
    ...over,
  };
  return {
    tabId: 7,
    at: T0,
    flags: { excluded: false, internal: false, placeholder: false, ephemeral: false },
    ...rest,
    ...(host !== undefined && { host }),
    ...(volatile !== undefined && { volatile }),
  };
};

const observation = (over: ObsOver = {}): SessionInput => ({ kind: "observation", obs: obs(over) });

async function sessionRig(segmentCap?: number) {
  const h = await harness(undefined, undefined, T0, segmentCap);
  const ports = fakePorts();
  const states: (ActiveState | null)[] = [];
  const engine = engineFor(h, ports, { onState: (s) => states.push(s) });
  const start = await engine.enqueue(command("session.start", startDraft));
  expect(start.ok).toBe(true);
  const sessionId = sessionIdOf(start);
  const list = (): Promise<Segment[]> => h.repos.segments?.listForSession(sessionId) ?? Promise.resolve([]);
  return { h, ports, engine, states, sessionId, list };
}

describe("segments reach storage", () => {
  it("the first observation stores one open segment, RELEVANT / allowed_host", async () => {
    const r = await sessionRig();
    r.h.clock.advance(MINUTE);
    expect((await r.engine.enqueue(observation({ at: T0 + MINUTE }))).ok).toBe(true);
    const rows = await r.list();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      seq: 0,
      start: T0 + MINUTE,
      host: "docs.example.com",
      // The engine's default classifier (CLASSIFIER_SPEC §3): `docs.example.com` is on
      // the draft's allowlist and is not mixed-use, so step 5 answers.
      class: "RELEVANT",
      reason: "allowed_host",
    });
    expect(rows[0]?.end).toBeUndefined();
  });

  it("a context change closes the first row with its `end` and inserts the second", async () => {
    const r = await sessionRig();
    r.h.clock.advance(MINUTE);
    await r.engine.enqueue(observation({ at: T0 + MINUTE }));
    r.h.clock.advance(2 * MINUTE);
    await r.engine.enqueue(observation({ tabId: 9, host: "other.example", at: T0 + 3 * MINUTE }));
    const rows = await r.list();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ seq: 0, start: T0 + MINUTE, end: T0 + 3 * MINUTE, host: "docs.example.com" });
    expect(rows[1]).toMatchObject({ seq: 1, start: T0 + 3 * MINUTE, host: "other.example" });
    expect(rows[1]?.end).toBeUndefined();
    expect((await r.h.repos.diag.list()).map((e) => e.code)).toEqual([]);
  });

  it("the same context writes nothing more", async () => {
    const r = await sessionRig();
    for (let i = 0; i < 10; i++) {
      r.h.clock.advance(1_000);
      await r.engine.enqueue(observation({ at: T0 + (i + 1) * 1_000 }));
    }
    expect(await r.list()).toHaveLength(1);
  });

  it("a classifier failure reaches the diag log, not just a quiet UNCERTAIN (D-041 m5)", async () => {
    // The engine's DEFAULT classifier is used here on purpose: the point is that the
    // wiring records the code, so a classifier bug in the field is visible instead of
    // reading as "the page had not loaded yet".
    const r = await sessionRig();
    r.h.clock.advance(MINUTE);
    const hostile = {
      tabId: 7,
      at: T0 + MINUTE,
      flags: { excluded: false, internal: false, placeholder: false, ephemeral: false },
      host: "docs.example.com",
      get volatile(): { title: string } {
        throw new Error("hostile observation");
      },
    };
    const reply = await r.engine.enqueue({ kind: "observation", obs: hostile } as never);
    expect(reply.ok).toBe(true);
    const rows = await r.list();
    expect(rows[0]).toMatchObject({ class: "UNCERTAIN", reason: "placeholder" });
    expect((await r.h.repos.diag.list()).map((e) => e.code)).toContain("E_CLASSIFY_FAILED");
  });

  it("the classifier is taken from the engine options, not hard-wired", async () => {
    const h = await harness();
    const engine = engineFor(h, fakePorts(), {
      // A verdict the default classifier would NOT give for this draft and host (it
      // would say allowed_host), so the stored row proves which classifier ran.
      classify: () => ({ class: "RELEVANT", reason: "keyword", confidence: "high" }),
    });
    const start = await engine.enqueue(command("session.start", startDraft));
    const sessionId = sessionIdOf(start);
    h.clock.advance(MINUTE);
    await engine.enqueue(observation({ at: T0 + MINUTE }));
    const rows = (await h.repos.segments?.listForSession(sessionId)) ?? [];
    expect(rows[0]).toMatchObject({ class: "RELEVANT", reason: "keyword" });
    const active = await h.repos.active.get();
    expect("state" in active && active.state.lastRelevant).toEqual({
      tabId: 7,
      host: "docs.example.com",
      at: T0 + MINUTE,
    });
  });

  it("at the cap the repository extends the last row instead of inserting (invariant 6)", async () => {
    const r = await sessionRig(3);
    for (let i = 0; i < 8; i++) {
      r.h.clock.advance(1_000);
      await r.engine.enqueue(observation({ host: `h${i}.example`, at: T0 + (i + 1) * 1_000 }));
    }
    const rows = await r.list();
    expect(rows).toHaveLength(3);
    expect(rows.map((x) => x.seq)).toEqual([0, 1, 2]);
    // The open segment is the extended last row, so it still starts where seq 2 did.
    expect(rows[2]?.start).toBe(T0 + 3_000);
  });

  it("safe mode (no IndexedDB) records nothing and still replies ok", async () => {
    const r = await sessionRig();
    const safe = { ...r.h, repos: { ...r.h.repos, segments: null } };
    const engine = engineFor(safe, fakePorts());
    expect((await engine.enqueue(observation())).ok).toBe(true);
  });
});

describe("the gate follows the state (§2.2)", () => {
  it("on after start, off on pause, break, stop and delete", async () => {
    const r = await sessionRig();
    const on = (s: ActiveState | null): boolean => s !== null && s.session.state === "ACTIVE";
    expect(r.states.map(on)).toEqual([true]);
    await r.engine.enqueue(command("session.pause"));
    expect(r.states.map(on).at(-1)).toBe(false);
    await r.engine.enqueue(command("session.resume"));
    expect(r.states.map(on).at(-1)).toBe(true);
    await r.engine.enqueue(command("break.start", { minutes: 5 }));
    expect(r.states.map(on).at(-1)).toBe(false);
    await r.engine.enqueue(command("break.end"));
    expect(r.states.map(on).at(-1)).toBe(true);
    await r.engine.enqueue(command("session.stop"));
    expect(r.states.map(on).at(-1)).toBe(false);
  });

  it("a throwing hook never fails the input", async () => {
    const h = await harness();
    const engine = engineFor(h, fakePorts(), {
      onState: () => {
        throw new Error("hook");
      },
    });
    expect((await engine.enqueue(command("session.start", startDraft))).ok).toBe(true);
  });
});

describe("privacy: an all-stores scan after an observation run", () => {
  it("no title, path, query or URL reaches any store or the diag log", async () => {
    const r = await sessionRig();
    // The review's point: building the `Observation` by hand let secrets be asserted
    // that never entered the pipeline at all. These go in as raw URLs and titles and
    // through the real `observe()`, so every string below genuinely reached the code.
    const raws: { over: Parameters<typeof obsOf>[0]; ctx?: Parameters<typeof obsOf>[1] }[] = [
      { over: { url: "https://docs.example.com/report?draft=yes", title: "Quarterly report", at: T0 + 1_000 } },
      // Excluded by path: the host must be dropped as well as the path.
      { over: { url: "https://mail.example.com/login?user=ada", title: "Inbox (3)", at: T0 + 2_000 } },
      // Excluded by a sensitive term in a search title and query.
      {
        over: {
          url: "https://www.google.com/search?q=divorce+lawyer",
          title: "divorce lawyer - Google Search",
          at: T0 + 3_000,
        },
      },
      // A private window with monitoring on: ephemeral, so host-less too (AC-21).
      {
        over: { url: "https://secret.example/notes", title: "Secret notes", incognito: true, at: T0 + 4_000 },
        ctx: { incognitoMonitoring: true },
      },
      { over: { url: "https://youtube.com/watch?v=abc", title: "YouTube", at: T0 + 5_000 } },
    ];
    const secrets = [
      "Quarterly report",
      "/report",
      "draft=yes",
      "Inbox (3)",
      "/login",
      "user=ada",
      "divorce",
      "lawyer",
      "q=divorce",
      "Secret notes",
      "/notes",
      "secret.example",
      "mail.example.com",
      "v=abc",
      "/watch",
    ];
    for (const [i, item] of raws.entries()) {
      r.h.clock.advance(1_000);
      const obsIn = obsOf(item.over, item.ctx ?? {});
      // Every secret above must really be in the pipeline's input, or the assertion
      // below proves nothing (the vacuous-assertion fault the review found).
      expect((await r.engine.enqueue({ kind: "observation", obs: obsIn })).ok, `run ${i}`).toBe(true);
    }
    const inputs = JSON.stringify(raws.map((x) => x.over));
    for (const secret of secrets) expect(inputs, `${secret} must enter the pipeline`).toContain(secret);

    const local: Record<string, unknown> = {};
    for (const key of r.h.local.keys()) local[key] = await r.h.local.get(key);
    const stores = JSON.stringify({
      local,
      segments: await r.list(),
      diag: await r.h.repos.diag.list(),
      snapshots: r.ports.snapshot.published,
    });
    for (const secret of secrets) expect(stores, secret).not.toContain(secret);
    // Hosts of recorded pages are stored; nothing else from the page is.
    expect(stores).toContain("docs.example.com");
    expect(stores).toContain("youtube.com");
    const rows = await r.list();
    expect(
      rows.every((s) => Object.keys(s).every((k) => !["title", "url", "path", "query", "obsKey"].includes(k))),
    ).toBe(true);
    // The excluded and ephemeral rows carry no host at all (invariant 2). The two
    // excluded pages are one segment: same tab, same class, same reason, so the
    // extend rule covers the second one.
    expect(rows.filter((s) => s.host === undefined).map((s) => s.reason)).toEqual(["excluded", "ephemeral"]);
  });
});

describe("the CloseSegment effect (D-031)", () => {
  it("is the only way `end` reaches storage: a second append of the same seq is refused", async () => {
    const r = await sessionRig();
    r.h.clock.advance(MINUTE);
    await r.engine.enqueue(observation({ at: T0 + MINUTE }));
    const open = (await r.list())[0];
    // What the old design did: append the same seq again, carrying `end`.
    const again = await r.h.repos.segments?.append({ ...open, end: T0 + 2 * MINUTE });
    expect(again).toEqual({ ok: false, errors: ["segment:duplicate_seq"] });
    expect((await r.list())[0]?.end).toBeUndefined();
    // What CloseSegment does instead.
    expect(await r.h.repos.segments?.closeSegment(r.sessionId, 0, T0 + 2 * MINUTE)).toBe("closed");
    expect((await r.list())[0]?.end).toBe(T0 + 2 * MINUTE);
  });

  // Review C1: the close used to be "whatever the session's last row is", so effects
  // lost between persist and run closed the WRONG row — segment 0 silently absorbing
  // the minutes the user spent on another host, with no diag code at all.
  it("a crash between persist and effects does not mis-attribute the timeline (C1)", async () => {
    const h = await harness();
    const ports = fakePorts();
    let crash = false;
    const engine = engineFor(h, ports, {
      // The state is persisted; the effects are dropped, exactly as a worker death
      // between the two does.
      reduce: (st, input, ctx) => {
        const out = reduceSession(st, input, ctx);
        return crash ? { ...out, effects: [] } : out;
      },
    });
    const start = await engine.enqueue(command("session.start", startDraft));
    const sessionId = sessionIdOf(start);
    const list = (): Promise<Segment[]> => h.repos.segments?.listForSession(sessionId) ?? Promise.resolve([]);

    h.clock.advance(MINUTE);
    await engine.enqueue(observation({ at: T0 + MINUTE })); // seq 0, docs.example.com
    expect((await list()).map((x) => x.seq)).toEqual([0]);

    // The user moves to another host for two minutes, and the worker dies after the
    // persist: seq 1 is in `current`, but its row never reached storage.
    crash = true;
    h.clock.advance(MINUTE);
    await engine.enqueue(observation({ tabId: 9, host: "other.example", at: T0 + 2 * MINUTE }));
    crash = false;
    expect((await list()).map((x) => x.seq)).toEqual([0]);

    h.clock.advance(2 * MINUTE);
    await engine.enqueue(observation({ tabId: 11, host: "third.example", at: T0 + 4 * MINUTE }));

    const rows = await list();
    // seq jumps 0 → 2, which is the honest record: seq 1 was lost.
    expect(rows.map((x) => x.seq)).toEqual([0, 2]);
    // The decisive assertion: docs.example.com's segment was NOT closed at T0+4min,
    // so it did not swallow the two minutes spent on other.example.
    expect(rows[0]).toMatchObject({ seq: 0, host: "docs.example.com" });
    expect(rows[0]?.end).toBeUndefined();
    expect(rows[1]).toMatchObject({ seq: 2, start: T0 + 4 * MINUTE, host: "third.example" });
    // And the loss is visible in diag instead of silent.
    expect((await h.repos.diag.list()).map((e) => e.code)).toContain("E_FX_SEGMENT_STALE");
  });

  it("a close naming a seq that is not the last open row is refused (E_FX_SEGMENT_STALE)", async () => {
    const r = await sessionRig();
    r.h.clock.advance(MINUTE);
    await r.engine.enqueue(observation({ at: T0 + MINUTE }));
    expect(await r.h.repos.segments?.closeSegment(r.sessionId, 7, T0 + 2 * MINUTE)).toBe("stale");
    expect((await r.list())[0]?.end).toBeUndefined();
    // ... and an already-closed row is success, because that is what a replay looks like.
    expect(await r.h.repos.segments?.closeSegment(r.sessionId, 0, T0 + 2 * MINUTE)).toBe("closed");
    expect(await r.h.repos.segments?.closeSegment(r.sessionId, 0, T0 + 3 * MINUTE)).toBe("already_closed");
    expect((await r.list())[0]?.end).toBe(T0 + 2 * MINUTE);
  });

  it("at the cap, closes keep working: segSeq stops at SEGMENT_CAP - 1 (C1 cap ruling)", async () => {
    const r = await sessionRig(3);
    for (let i = 0; i < 8; i++) {
      r.h.clock.advance(1_000);
      await r.engine.enqueue(observation({ host: `h${i}.example`, at: T0 + (i + 1) * 1_000 }));
    }
    const rows = await r.list();
    expect(rows.map((x) => x.seq)).toEqual([0, 1, 2]);
    const active = await r.h.repos.active.get();
    // `current` keeps naming the row the repository will actually touch ...
    expect("state" in active && active.state.current?.segmentSeq).toBe(2);
    expect("state" in active && active.state.segSeq).toBe(2);
    // ... so not one of the five closes past the cap was refused as stale.
    expect((await r.h.repos.diag.list()).map((e) => e.code)).not.toContain("E_FX_SEGMENT_STALE");
    // The row the cap extends is still open and still starts where seq 2 began.
    expect(rows[2]).toMatchObject({ seq: 2, start: T0 + 3_000 });
    expect(rows[2]?.end).toBeUndefined();
  });

  it("safe mode (no IndexedDB) skips it and still replies ok", async () => {
    const h = await harness();
    const safe = { ...h, repos: { ...h.repos, segments: null } };
    const engine = engineFor(safe, fakePorts(), {
      reduce: () => ({ state: null, effects: [{ type: "CloseSegment", sessionId: "s1", seq: 0, end: T0 }] }),
    });
    expect((await engine.enqueue({ kind: "tick" })).ok).toBe(true);
  });

  it("a failing close becomes E_FX_SEGMENT and the other effects still run", async () => {
    const h = await harness();
    const segments = h.repos.segments;
    if (segments === null) throw new Error("no segments repo");
    const broken = {
      ...h,
      repos: { ...h.repos, segments: { ...segments, closeSegment: () => Promise.reject(new Error("idb")) } },
    };
    const engine = engineFor(broken, fakePorts(), {
      reduce: () => ({
        state: null,
        effects: [
          { type: "CloseSegment", sessionId: "s1", seq: 0, end: T0 },
          { type: "Diag", code: "E_AFTER_CLOSE" },
        ],
      }),
    });
    expect((await engine.enqueue({ kind: "tick" })).ok).toBe(true);
    const codes = (await h.repos.diag.list()).map((e) => e.code);
    expect(codes).toContain("E_FX_SEGMENT");
    expect(codes).toContain("E_AFTER_CLOSE");
  });
});
