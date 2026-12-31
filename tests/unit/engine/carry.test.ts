/**
 * ADR-0010 / D-086 (closing B-014 / D-081): what a new session inherits from the hour
 * before it, through the engine's real `session.start` path.
 *
 * Two values, by two different routes, because they are two different kinds of thing:
 * the hourly cap is **derived** from the `InterventionRecord`s that already exist, and
 * the mute is **read** from one persisted key, because nothing can reconstruct an
 * intention. Every test here stops a session and starts another, which is the whole case:
 * `session.start` builds `policy` from scratch and used to throw both away.
 */
import { describe, expect, it } from "vitest";
import { HOUR_MS } from "../../../src/core/policy";
import { KEY_QUIET } from "../../../src/shell/storage/kvRepos";
import {
  command,
  engineFor,
  fakePorts,
  harness,
  sessionIdOf,
  startDraft,
  type FakePorts,
  type Harness,
  MIN,
} from "./fakes";
import type { Observation } from "../../../src/core/observation";
import type { ActiveState, InterventionRecord } from "../../../src/core/types";

/** An irrelevant page, in the shape `tests/unit/engine/alerts.test.ts` uses. */
const obs = (at: number, host = "news.example.com"): Observation => ({
  tabId: 7,
  at,
  flags: { excluded: false, internal: false, placeholder: false, ephemeral: false },
  volatile: { title: "something else", pathHint: "/watch" },
  host,
});

const SEC = 1_000;
/** DRIFT_SPEC's default threshold, as the other engine suites use it. */
const DRIFT_SEC = 90;

type Rig = {
  h: Harness;
  ports: FakePorts;
  engine: ReturnType<typeof engineFor>;
  sessionId: string;
  state: () => Promise<ActiveState | null>;
  records: (sessionId: string) => Promise<InterventionRecord[]>;
  drain: () => Promise<void>;
};

function rigOver(h: Harness, ports: FakePorts, engine: ReturnType<typeof engineFor>, sessionId: string): Rig {
  return {
    h,
    ports,
    engine,
    sessionId,
    state: async () => {
      const read = await h.repos.active.get();
      return "state" in read ? read.state : null;
    },
    records: (id) => h.repos.interventions?.listForSession(id) ?? Promise.resolve([]),
    drain: () => engine.run(() => Promise.resolve(undefined)),
  };
}

async function startSession(h: Harness, ports: FakePorts, engine: ReturnType<typeof engineFor>): Promise<Rig> {
  const reply = await engine.enqueue(command("session.start", startDraft));
  expect(reply.ok, "session.start must succeed").toBe(true);
  return rigOver(h, ports, engine, sessionIdOf(reply));
}

async function firstSession(mode = "gentle"): Promise<Rig> {
  const h = await harness();
  const ports = fakePorts();
  const engine = engineFor(h, ports);
  const reply = await engine.enqueue(
    command("session.start", { draft: { ...startDraft.draft, mode, nextStep: "Outline section 2" } }),
  );
  expect(reply.ok).toBe(true);
  return rigOver(h, ports, engine, sessionIdOf(reply));
}

/** An irrelevant page, then a tick past the drift threshold: one delivered check-in. */
async function drift(r: Rig): Promise<void> {
  const at = r.h.clock.now();
  r.h.clock.advance(MIN);
  expect((await r.engine.enqueue({ kind: "observation", obs: obs(at + MIN) })).ok).toBe(true);
  r.h.clock.advance(DRIFT_SEC * SEC);
  expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
  await r.drain();
}

/** Ends the session and waits for the summary that writes its `endedAt` record. */
async function stop(r: Rig): Promise<void> {
  expect((await r.engine.enqueue(command("session.stop", {}))).ok).toBe(true);
  await r.drain();
}

describe("ADR-0010 §1 the hourly cap is derived, not stored", () => {
  it("a new session inherits the deliveries of the hour before it", async () => {
    const r = await firstSession();
    await drift(r);
    const before = await r.records(r.sessionId);
    expect(before, "the first session must really have delivered").toHaveLength(1);
    await stop(r);

    r.h.clock.advance(MIN);
    const next = await startSession(r.h, r.ports, r.engine);
    const state = await next.state();
    expect(state?.policy.deliveredAt, "the hour, not the session, is what FR-I7 is about").toEqual([
      before[0]?.createdAt,
    ]);
    expect(state?.policy.lastDeliveredAt).toBe(before[0]?.createdAt);
    // The per-session counters are per-session by definition and still reset.
    expect(state?.policy.sessionCount).toBe(0);
    expect(state?.policy.repeatsByEpisode).toEqual({});
    expect(state?.policy.level).toBe(0);
  });

  it("drops the deliveries that fell out of the hour", async () => {
    const r = await firstSession();
    await drift(r);
    expect(await r.records(r.sessionId)).toHaveLength(1);
    await stop(r);

    // An hour and a minute later: the record is still on disk, and no longer in the hour.
    r.h.clock.advance(HOUR_MS + MIN);
    const next = await startSession(r.h, r.ports, r.engine);
    const state = await next.state();
    expect(state?.policy.deliveredAt, "an hour-old delivery is not in the last hour").toEqual([]);
    expect(state?.policy.lastDeliveredAt, "and there is no last delivery to be inside a cooldown of").toBeUndefined();
  });

  it("drops a delivery older than the hour from a session that ended inside it", async () => {
    // The case the session walk cannot answer, and the one a negative control found this
    // test file missing. A 90-minute session that ended five minutes ago **is** a session
    // that ended inside the hour, so every one of its records is read — including the ones
    // from 80 minutes ago, which are not in the last hour and must not count. Filtering by
    // `endedAt` alone would carry them.
    const r = await firstSession();
    await stop(r);
    const at = r.h.clock.now();
    const old = at - 80 * MIN;
    const recent = at - 10 * MIN;
    for (const [i, createdAt] of [old, recent].entries()) {
      const written = await r.h.repos.interventions?.put({
        sessionId: r.sessionId,
        id: `iv${i}`,
        episodeId: "e1",
        level: 1,
        createdAt,
        deliveredVia: ["badge", "panel", "notification"],
      });
      expect(written?.ok).toBe(true);
    }
    r.h.clock.advance(MIN);
    const next = await startSession(r.h, r.ports, r.engine);
    expect((await next.state())?.policy.deliveredAt, "only the delivery inside the hour").toEqual([recent]);
  });

  it("the carried cap really silences the next session, by name", async () => {
    // The point of the carry, asserted as the user would feel it: four deliveries inside
    // the hour is `maxPerHour` (the default), so the new session's first drift is refused
    // — and refused as `hourly_cap`, not as a cooldown or an accident.
    const r = await firstSession("strict");
    for (let i = 0; i < 4; i += 1) {
      await drift(r);
      r.h.clock.advance(6 * MIN);
      // A fresh episode each time: back on task, then away again.
      expect((await r.engine.enqueue({ kind: "observation", obs: obs(r.h.clock.now(), "docs.example.com") })).ok).toBe(
        true,
      );
      await r.drain();
    }
    expect(await r.records(r.sessionId)).toHaveLength(4);
    await stop(r);

    r.h.clock.advance(MIN);
    const next = await startSession(r.h, r.ports, r.engine);
    expect((await next.state())?.policy.deliveredAt).toHaveLength(4);
    await drift(next);
    expect(await next.records(next.sessionId), "the fifth interruption of the hour must not land").toHaveLength(0);
  });

  it("trims to the validator's cap, so a generous carry cannot become a failed start", async () => {
    // `validateActiveState` caps `deliveredAt` at 50 (DATA_MODEL §8.1) and **refuses** a
    // state above it, so an untrimmed carry would make `persist` fail and `session.start`
    // answer `storage_error` — a session the user could not begin at all. The hourly
    // ceiling is 6, so 60 records in an hour means a build with another cap wrote them;
    // the newest 50 are the ones the hour is about.
    const r = await firstSession();
    await stop(r);
    const at = r.h.clock.now();
    for (let i = 0; i < 60; i += 1) {
      const written = await r.h.repos.interventions?.put({
        sessionId: r.sessionId,
        id: `iv${i}`,
        episodeId: "e1",
        level: 1,
        createdAt: at - 60 * SEC + i,
        deliveredVia: ["badge", "panel", "notification"],
      });
      expect(written?.ok, `record ${i}`).toBe(true);
    }
    r.h.clock.advance(MIN);
    const next = await startSession(r.h, r.ports, r.engine);
    const carried = (await next.state())?.policy.deliveredAt ?? [];
    expect(carried).toHaveLength(50);
    expect(carried.at(-1), "the newest are kept").toBe(at - 60 * SEC + 59);
    expect(carried[0]).toBe(at - 60 * SEC + 10);
  });

  it("starts clean when the hour before it was quiet", async () => {
    const r = await firstSession();
    await stop(r);
    r.h.clock.advance(MIN);
    const next = await startSession(r.h, r.ports, r.engine);
    expect((await next.state())?.policy.deliveredAt).toEqual([]);
  });

  it("a failed read is not a failed start", async () => {
    // The hour's history is a nicety; starting a session is not. A read that throws leaves
    // `deliveredAt` empty — the behaviour of every build before this one — and the session
    // starts, because refusing to start would be the worse answer.
    const h = await harness();
    const ports = fakePorts();
    const sessions = h.repos.sessions;
    expect(sessions).not.toBeNull();
    const broken: Harness = {
      ...h,
      repos: {
        ...h.repos,
        sessions:
          sessions === null
            ? null
            : {
                ...sessions,
                list: () => Promise.reject(new Error("idb is having a day")),
              },
      },
    };
    const engine = engineFor(broken, ports);
    const r = await startSession(broken, ports, engine);
    expect((await r.state())?.policy.deliveredAt).toEqual([]);
    expect((await r.state())?.session.state).toBe("ACTIVE");
  });
});

describe("ADR-0010 §2 the mute is persisted, and only a timed mute carries", () => {
  it("a timed mute is written to the key the moment it is set", async () => {
    const r = await firstSession();
    const reply = await r.engine.enqueue(command("mute.set", { minutes: 60 }));
    expect(reply.ok).toBe(true);
    const mutedUntil = (await r.state())?.policy.mutedUntil;
    expect(mutedUntil).toBe(r.h.clock.now() + 60 * MIN);
    expect(
      await r.h.local.get(KEY_QUIET),
      "written at the mute, not at the session's end, so a dying worker loses nothing",
    ).toEqual({ mutedUntil });
  });

  it("carries a timed mute into the next session", async () => {
    const r = await firstSession();
    expect((await r.engine.enqueue(command("mute.set", { minutes: 60 }))).ok).toBe(true);
    const mutedUntil = (await r.state())?.policy.mutedUntil;
    await stop(r);

    r.h.clock.advance(5 * MIN);
    const next = await startSession(r.h, r.ports, r.engine);
    expect((await next.state())?.policy.mutedUntil, "a 60-minute mute is about the clock").toBe(mutedUntil);
    // And it is really quiet out there, not merely recorded as such.
    await drift(next);
    expect(await next.records(next.sessionId)).toHaveLength(0);
  });

  it("does NOT carry a 'rest of this session' mute: that session is over", async () => {
    const r = await firstSession();
    expect((await r.engine.enqueue(command("mute.set", { minutes: -1 }))).ok).toBe(true);
    const pinned = (await r.state())?.policy.mutedUntil;
    expect(pinned, "the session mute is still in force for this session").toBeGreaterThan(r.h.clock.now());
    expect(await r.h.local.get(KEY_QUIET), "and is never written: there is nothing to carry").toBeUndefined();
    await stop(r);

    r.h.clock.advance(MIN);
    const next = await startSession(r.h, r.ports, r.engine);
    expect((await next.state())?.policy.mutedUntil).toBeUndefined();
  });

  it("a session mute replaces a timed one, and clears the key with it", async () => {
    // The user's newest choice wins in state, so it must win on the key too. Leaving the
    // old timed mute behind would bring back a decision they had already overridden.
    const r = await firstSession();
    expect((await r.engine.enqueue(command("mute.set", { minutes: 60 }))).ok).toBe(true);
    expect(await r.h.local.get(KEY_QUIET)).toBeDefined();
    expect((await r.engine.enqueue(command("mute.set", { minutes: -1 }))).ok).toBe(true);
    expect(await r.h.local.get(KEY_QUIET)).toBeUndefined();
  });

  it("unmuting clears the key", async () => {
    const r = await firstSession();
    expect((await r.engine.enqueue(command("mute.set", { minutes: 60 }))).ok).toBe(true);
    expect((await r.engine.enqueue(command("mute.set", { minutes: 0 }))).ok).toBe(true);
    expect((await r.state())?.policy.mutedUntil).toBeUndefined();
    expect(await r.h.local.get(KEY_QUIET)).toBeUndefined();
  });

  it("a mute that has run out is not carried", async () => {
    const r = await firstSession();
    expect((await r.engine.enqueue(command("mute.set", { minutes: 15 }))).ok).toBe(true);
    await stop(r);
    r.h.clock.advance(16 * MIN);
    const next = await startSession(r.h, r.ports, r.engine);
    expect((await next.state())?.policy.mutedUntil, "expired quiet is not quiet").toBeUndefined();
  });

  it("a corrupt key does not silence the next session", async () => {
    const r = await firstSession();
    await stop(r);
    await r.h.local.set(KEY_QUIET, { mutedUntil: "for ever" });
    r.h.clock.advance(MIN);
    const next = await startSession(r.h, r.ports, r.engine);
    expect((await next.state())?.policy.mutedUntil).toBeUndefined();
    await drift(next);
    expect(await next.records(next.sessionId), "a corrupt mute must not be able to silence this").toHaveLength(1);
  });

  it("a mute refused by the reducer writes nothing", async () => {
    const r = await firstSession();
    expect((await r.engine.enqueue(command("mute.set", { minutes: 7 }))).ok, "7 is not an allowed value").toBe(false);
    expect(await r.h.local.get(KEY_QUIET)).toBeUndefined();
  });
});
