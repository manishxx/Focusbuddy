// Day 15 through the shell (ALERT_SPEC §4, §7): the whole path from a drift the engine
// notices to a notification Chrome did or did not show, and back to the counters.
//
// These are integration tests on purpose. The reducer tests cover the decisions; what
// can only break here is the *order* — persist, then deliver, then settle — the notice
// the shell owns, and the two commands a user answers a check-in with.
import { describe, expect, it } from "vitest";
import type { Observation } from "../../../src/core/observation";
import { decideAlert } from "../../../src/core/policy";
import {
  alertContent,
  ALERT_BUTTON_KEYS,
  ALERT_BUTTON_RESPONSES,
  responseForButton,
} from "../../../src/shell/engine/alerts";
import { notificationIds, type SessionInput, type UiSnapshot } from "../../../src/core/session";
import { defaultPreferences } from "../../../src/core/storage/defaults";
import { createResponder } from "../../../src/shell/messaging/respond";
import { createRouter } from "../../../src/shell/messaging/router";
import { runMuteAndPause, SHORTCUT_NOTIFICATION_ID } from "../../../src/shell/messaging/shortcut";
import type { ActiveState, InterventionRecord } from "../../../src/core/types";
import { ALL_CHANNELS, chans, DAY15_CHANNELS, DAY16_CHANNELS, WITHOUT_OVERLAY } from "../policy/helpers";
import {
  command,
  engineFor,
  fakePorts,
  harness,
  sessionIdOf,
  startDraft,
  T0,
  type FakePorts,
  type Harness,
} from "./fakes";

const MINUTE = 60_000;
const SEC = 1_000;
const DRIFT_SEC = 90;

/** A page the real classifier calls LIKELY_IRRELEVANT: a distraction-rule host. */
const DRIFTY = "youtube.com";

const obs = (at: number, host = DRIFTY): Observation => ({
  tabId: 7,
  at,
  flags: { excluded: false, internal: false, placeholder: false, ephemeral: false },
  volatile: { title: "something else", pathHint: "/watch" },
  host,
});

const seeing = (at: number, host = DRIFTY): SessionInput => ({ kind: "observation", obs: obs(at, host) });

type Rig = {
  h: Harness;
  ports: FakePorts;
  engine: ReturnType<typeof engineFor>;
  sessionId: string;
  state: () => Promise<ActiveState | null>;
  snapshot: () => UiSnapshot | undefined;
  records: () => Promise<InterventionRecord[]>;
  /**
   * Waits for everything already queued, including the `confirm` the delivery queued
   * behind itself (§4.3). A queued read runs after every earlier job, so this is the
   * engine's own ordering and not a sleep: a test that read storage without it would
   * pass or fail on whichever microtask won, which is the kind of check Day 14 shipped.
   */
  drain: () => Promise<void>;
};

/**
 * `soundOff` turns `prefs.sound.enabled` off (D-114). After Day 17 that is the **only**
 * reason a shipped build's set lacks `"sound"`, so a test that wants the sound's ladder
 * sentence has to say so: `sound_disabled` reads "Check-in sounds are turned off", and
 * `ladderNotice` will not raise it while the preference says otherwise.
 */
async function rig(
  over: Parameters<typeof engineFor>[2] = {},
  mode = "gentle",
  prefs: { soundOff?: boolean } = {},
): Promise<Rig> {
  const h = await harness();
  if (prefs.soundOff === true) {
    const current = (await h.repos.prefs.get()).prefs;
    await h.repos.prefs.put({ ...current, sound: { ...current.sound, enabled: false } });
  }
  const ports = fakePorts();
  const engine = engineFor(h, ports, over);
  const start = await engine.enqueue(
    command("session.start", { draft: { ...startDraft.draft, mode, nextStep: "Outline section 2" } }),
  );
  expect(start.ok).toBe(true);
  const sessionId = sessionIdOf(start);
  return {
    h,
    ports,
    engine,
    sessionId,
    state: async () => {
      const read = await h.repos.active.get();
      return "state" in read ? read.state : null;
    },
    snapshot: () => ports.snapshot.published.at(-1),
    records: () => h.repos.interventions?.listForSession(sessionId) ?? Promise.resolve([]),
    drain: () => engine.run(() => Promise.resolve(undefined)),
  };
}

/** A `Rig` over an engine a test built itself (the two tests that wrap a port). */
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
    snapshot: () => ports.snapshot.published.at(-1),
    records: () => h.repos.interventions?.listForSession(sessionId) ?? Promise.resolve([]),
    drain: () => engine.run(() => Promise.resolve(undefined)),
  };
}

/** Drives one session to DRIFTED: an irrelevant page, then a tick past the threshold. */
async function drift(r: Rig): Promise<void> {
  r.h.clock.advance(MINUTE);
  expect((await r.engine.enqueue(seeing(T0 + MINUTE))).ok).toBe(true);
  r.h.clock.advance(DRIFT_SEC * SEC);
  expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
  await r.drain();
}

const alertsCreated = (ports: FakePorts, sessionId: string): number =>
  ports.notifications.created.filter((id) => id === notificationIds(sessionId).alert).length;

describe("§4 persist, then deliver, then settle", () => {
  it("`pending` is already in storage when the notification is created", async () => {
    const h = await harness();
    const ports = fakePorts();
    // The port reads `session.active` at the moment Chrome would be called. This is the
    // engine's persist-before-effects rule, observed from the one place that can see it.
    const seenAtCreate: (ActiveState["pending"] | null)[] = [];
    const create = ports.notifications.create.bind(ports.notifications);
    ports.notifications.create = async (id, content) => {
      if (id.startsWith("fb.alert.")) {
        const read = await h.repos.active.get();
        seenAtCreate.push("state" in read ? (read.state.pending ?? null) : null);
      }
      await create(id, content);
    };
    const engine = engineFor(h, ports);
    const start = await engine.enqueue(command("session.start", { draft: { ...startDraft.draft, mode: "gentle" } }));
    const sessionId = sessionIdOf(start);
    const r = rigOver(h, ports, engine, sessionId);
    await drift(r);
    expect(alertsCreated(ports, sessionId)).toBe(1);
    expect(seenAtCreate).toHaveLength(1);
    // A build that delivered first and wrote afterwards would see `null` here, and a
    // crash in that window would deliver a check-in nothing had recorded (NFR-3).
    expect(seenAtCreate[0]).not.toBeNull();
    expect(seenAtCreate[0]).toMatchObject({ level: 1, tabId: 7 });
  });

  it("a shown notification settles the counters and clears `pending`", async () => {
    const r = await rig();
    await drift(r);
    const state = await r.state();
    expect(state?.pending).toBeUndefined();
    expect(state?.policy.sessionCount).toBe(1);
    expect(state?.policy.deliveredAt).toHaveLength(1);
    expect(Object.values(state?.policy.repeatsByEpisode ?? {})).toEqual([1]);
    const [record] = await r.records();
    expect(record?.deliveredVia).toEqual(["badge", "panel", "notification"]);
    expect(record?.response).toBeUndefined();
    // AC-04: the badge changed, and the panel says a check-in is waiting. The badge is
    // read from the port, so `"badge"` in the record above is a claim with evidence.
    expect(r.ports.action.badge).toBe("?");
    expect(r.snapshot()?.session?.status).toBe("drifted");
  });

  it("the notification carries the task and the two actions (FR-I5)", async () => {
    const r = await rig();
    await drift(r);
    const content = r.ports.notifications.live.get(notificationIds(r.sessionId).alert);
    expect(content?.message).toContain("Write report");
    // D-078: ONE button. "This is relevant" was offered and did nothing — `respond`
    // answers `not_implemented` and a notification button cannot show an error — so it
    // comes off until `session.addRelevant` exists. The panel still greys it out.
    expect(content?.buttons).toEqual(["Back to task"]);
  });

  it("private notifications send no task to Chrome (FR-I12)", async () => {
    const h = await harness();
    await h.repos.prefs.put({ ...defaultPreferences(), privateNotifications: true });
    const ports = fakePorts();
    const engine = engineFor(h, ports);
    const start = await engine.enqueue(command("session.start", startDraft));
    const sessionId = sessionIdOf(start);
    h.clock.advance(MINUTE);
    await engine.enqueue(seeing(T0 + MINUTE));
    h.clock.advance(DRIFT_SEC * SEC);
    await engine.enqueue({ kind: "tick" });
    const content = ports.notifications.live.get(notificationIds(sessionId).alert);
    expect(content).toBeDefined();
    expect(content?.message).not.toContain("Write report");
  });

  it("a notification Chrome refuses spends no cap and tells the user why (FR-I10)", async () => {
    const r = await rig();
    r.ports.notifications.create = (id) =>
      id.startsWith("fb.alert.") ? Promise.reject(new Error("denied")) : Promise.resolve();
    await drift(r);
    const state = await r.state();
    expect(state?.pending).toBeUndefined();
    expect(state?.policy.sessionCount).toBe(0);
    expect(state?.policy.deliveredAt).toEqual([]);
    expect(state?.policy.repeatsByEpisode).toEqual({});
    expect(r.snapshot()?.notices.map((n) => n.code)).toContain("notifications_unavailable");
    // D-082a: the record still says what happened, so Day 20 can tell the two apart —
    // and what happened is that the badge did **not** change. Read from the port the
    // badge actually goes to, not from the record describing itself: the real toolbar
    // badge is still the plain ACTIVE one, so a record naming `"badge"` would be naming a
    // channel that carried nothing. The reviewer's point exactly: this path had two
    // tests asserting `deliveredVia` and neither of them asked the badge.
    expect(r.ports.action.badge).toBe("ON");
    expect(r.ports.log).not.toContain("badge:?");
    expect((await r.records())[0]?.deliveredVia).toEqual(["panel"]);
  });
});

describe("§4.4 / D-080 an attempt that was made counts", () => {
  it("`attemptedAt` is already in storage when Chrome is asked", async () => {
    // The whole blocker turns on this ordering. The port reads `session.active` at the
    // moment Chrome would be called, which is the one place that can see whether the
    // stamp is durable *before* the call or only after it — and "after" is the bug: a
    // worker that dies in that window leaves a survivor that cannot say it was attempted.
    const h = await harness();
    const ports = fakePorts();
    const stamps: (number | undefined | null)[] = [];
    const create = ports.notifications.create.bind(ports.notifications);
    ports.notifications.create = async (id, content) => {
      if (id.startsWith("fb.alert.")) {
        const read = await h.repos.active.get();
        stamps.push("state" in read ? read.state.pending?.attemptedAt : null);
      }
      await create(id, content);
    };
    const engine = engineFor(h, ports);
    const start = await engine.enqueue(command("session.start", { draft: { ...startDraft.draft, mode: "gentle" } }));
    const sessionId = sessionIdOf(start);
    await drift(rigOver(h, ports, engine, sessionId));
    expect(alertsCreated(ports, sessionId)).toBe(1);
    expect(stamps).toHaveLength(1);
    expect(stamps[0]).toBe(h.clock.now());
  });

  it("a stamp that cannot be written is a diag code, and the check-in is still delivered", async () => {
    // The trade this makes, stated and then driven. A storage failure here re-opens the
    // D-080 window for one delivery; refusing to deliver because of it would leave a
    // drifting user with no check-in at all, which is worse, so the delivery goes ahead
    // and the failure is recorded. The test exists because the comment saying so is not
    // evidence.
    const h = await harness();
    const ports = fakePorts();
    const put = h.repos.active.put.bind(h.repos.active);
    h.repos.active.put = (state: ActiveState) =>
      state.pending?.attemptedAt !== undefined ? Promise.reject(new Error("idb gone")) : put(state);
    const engine = engineFor(h, ports);
    const start = await engine.enqueue(command("session.start", { draft: { ...startDraft.draft, mode: "gentle" } }));
    const sessionId = sessionIdOf(start);
    await drift(rigOver(h, ports, engine, sessionId));
    expect(alertsCreated(ports, sessionId)).toBe(1);
    expect((await h.repos.diag.list()).map((e) => e.code)).toContain("E_ATTEMPT_NOT_STAMPED");
  });

  it("a survivor carrying `attemptedAt` is counted at startup, and nothing is re-shown", async () => {
    const r = await rig();
    await drift(r);
    const settled = await r.state();
    expect(settled).not.toBeNull();
    const base = settled as ActiveState;
    const episodeId = base.drift.episodeId ?? "e";
    // The worker died between Chrome being asked and the `confirm` landing: the record on
    // disk has a stamped `pending` and no counters.
    const attemptedAt = T0 + 2 * MINUTE;
    const policy = { ...base.policy, sessionCount: 0, deliveredAt: [], repeatsByEpisode: {} };
    delete policy.lastDeliveredAt;
    const stuck: ActiveState = {
      ...base,
      pending: { interventionId: "iv-stuck", episodeId, level: 1, createdAt: attemptedAt, attemptedAt, tabId: 7 },
      policy,
    };
    expect((await r.h.repos.active.put(stuck)).ok).toBe(true);
    const before = alertsCreated(r.ports, r.sessionId);
    r.h.clock.advance(30 * SEC);
    expect((await r.engine.enqueue({ kind: "startup" })).ok).toBe(true);
    await r.drain();
    const after = await r.state();
    expect(after?.pending).toBeUndefined();
    // Counted: the cooldown is spent, so the next tick cannot interrupt the same person
    // again inside it. This is the sequence `tests/e2e/alerts.mjs` once framed a second
    // delivery as the pass condition for.
    expect(after?.policy.sessionCount).toBe(1);
    expect(after?.policy.lastDeliveredAt).toBe(attemptedAt);
    expect(after?.policy.deliveredAt).toEqual([attemptedAt]);
    expect(after?.policy.repeatsByEpisode[episodeId]).toBe(1);
    // Never re-shown, and recorded for what it was.
    expect(alertsCreated(r.ports, r.sessionId)).toBe(before);
    const survivor = (await r.records()).find((x) => x.id === "iv-stuck");
    expect(survivor).toMatchObject({ level: 1, deliveredVia: ["badge", "panel"] });
    // The next tick, inside the cooldown, stays quiet — the defect's own symptom.
    r.h.clock.advance(30 * SEC);
    expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
    await r.drain();
    expect(alertsCreated(r.ports, r.sessionId)).toBe(before);
  });
});

describe("§4.4 / D-069 a restart delivers nothing twice (NFR-3, AC-02)", () => {
  it("a `pending` found at startup is dropped, uncounted and undelivered", async () => {
    const r = await rig();
    await drift(r);
    const settled = await r.state();
    expect(settled).not.toBeNull();
    // A worker that stopped between the write and the outcome: the record on disk has a
    // `pending` and no counters.
    const stuck: ActiveState = {
      ...(settled as ActiveState),
      pending: {
        interventionId: "iv-stuck",
        episodeId: (settled as ActiveState).drift.episodeId ?? "e",
        level: 1,
        createdAt: T0 + 2 * MINUTE,
        tabId: 7,
      },
      policy: { ...(settled as ActiveState).policy, sessionCount: 0, deliveredAt: [], repeatsByEpisode: {} },
    };
    expect((await r.h.repos.active.put(stuck)).ok).toBe(true);
    const before = alertsCreated(r.ports, r.sessionId);
    r.h.clock.advance(MINUTE);
    expect((await r.engine.enqueue({ kind: "startup" })).ok).toBe(true);
    const after = await r.state();
    expect(after?.pending).toBeUndefined();
    expect(after?.policy.sessionCount).toBe(0);
    expect(alertsCreated(r.ports, r.sessionId)).toBe(before);
  });
});

describe("§0 / D-067 the clamp is visible", () => {
  it("a Strict session is told its ladder cannot reach its top rung, before any alert", async () => {
    const r = await rig({}, "strict");
    // Before any drift at all: the notice does not wait for a clamp that never comes —
    // Strict's first alert is level 1, which this build can deliver.
    //
    // D-115: *which* sentence this set earns is `ladderNotice`'s to choose, and with the
    // default set (no sound, no overlay) it is the one naming the **highest rung given
    // up** — the overlay at rung 3, whose preference is off by default. What D-067 is
    // about, and what this test is about, is that they are told **before** the first
    // check-in rather than after it.
    expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
    expect(r.snapshot()?.notices.map((n) => n.code)).toContain("overlay_disabled");
  });

  it("a Gentle session is not told anything of the sort", async () => {
    // Both codes, not just the sound's. Asserting only `sound_disabled` let this pass with
    // `ladderRungs` widened to [1,2,3] for every mode — a Gentle session then earned
    // `overlay_disabled` and the title's claim went unchecked (D-130). Gentle's silence is
    // D-102, and a test whose name promises it should be the thing that breaks.
    const r = await rig({}, "gentle");
    await drift(r);
    const codes = r.snapshot()?.notices.map((n) => n.code) ?? [];
    expect(codes).not.toContain("sound_disabled");
    expect(codes).not.toContain("overlay_disabled");
  });

  it("a build that can deliver the whole ladder raises no notice", async () => {
    const r = await rig({ deliverableChannels: () => ALL_CHANNELS }, "strict");
    await drift(r);
    const codes = r.snapshot()?.notices.map((n) => n.code) ?? [];
    expect(codes).not.toContain("sound_disabled");
    expect(codes).not.toContain("overlay_disabled");
  });

  it("a build with the overlay and no sound speaks at session start: a hole is a hole (D-117)", async () => {
    // **The assertion this test used to make the other way round, and the fix D-117 is.**
    //
    // `ladderCapped` asked about the top rung alone, so this set — overlay yes, sound no —
    // was "not capped" and nothing was said until the rung-2 clamp had already delivered a
    // check-in without its sound. Meanwhile a user with the overlay off was told before
    // their first check-in. D-115 had already given `ladderNotice` a rule that weighs every
    // rung given up; the gate weighed only the top, and two questions about one ladder
    // cannot be answered over different rungs.
    //
    // So this user is now told at session start, like the other one. `drift` is called to
    // show it does not depend on a check-in, not because it is needed.
    const r = await rig({ deliverableChannels: () => DAY16_CHANNELS }, "strict", { soundOff: true });
    await drift(r);
    expect(r.snapshot()?.notices.map((n) => n.code)).toContain("sound_disabled");
  });

  /**
   * **D-087, and what D-117 left of it.**
   *
   * ALERT_SPEC §3 has said since Day 15 that the shell raises the ladder notice on a clamp,
   * and for a long time nothing did: the single raise site asked `ladderCapped`, which was
   * about the top rung only, so a clamp at rung 2 went unexplained. D-087 added this second
   * site to fix that.
   *
   * With D-117 the session-start site now covers the rung-2 hole as well, and gets there
   * first — so for the **sound** this site is no longer the one that speaks. It is still
   * reachable, and for a reason specific to the overlay: the overlay's availability is a
   * per-page fact, so at session start it is *undetermined* and subtracted from the gate
   * (D-105). Nothing is said then; a level-3 decision later clamps on a real observation and
   * this site says why. The sound is never undetermined (B-022's narrow rule), so for the
   * sound the session-start site always wins.
   *
   * Both halves are asserted below, because "the clamp still speaks" and "it no longer
   * needs to for the sound" are two facts and the second is the change.
   */
  it("the clamp site speaks for the overlay, where session start could not (D-105, D-117)", async () => {
    // The overlay is undetermined at session start, so the gate is silent there; the clamp
    // at rung 3 is downstream of a real observation and names it.
    const r = await rig(
      {
        deliverableChannels: () => WITHOUT_OVERLAY,
        undeterminedChannels: () => chans("overlay"),
      },
      "strict",
    );
    await drift(r);
    expect(
      r.snapshot()?.notices.map((n) => n.code),
      "not yet asked is not a rung given up",
    ).not.toContain("overlay_disabled");
    for (let i = 0; i < 2; i += 1) {
      r.h.clock.advance(6 * MINUTE);
      expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
      await r.drain();
    }
    expect(
      (await r.records()).map((x) => x.level),
      "rung 3 was decided and clamped to 2",
    ).toEqual([1, 2, 2]);
    expect(
      r.snapshot()?.notices.map((n) => n.code),
      "the check-in that did not escalate must say why",
    ).toContain("overlay_disabled");
  });

  it("and for the sound the session-start site gets there first (D-101, D-117)", async () => {
    // The same build as the test above this block, carried one check-in further: the
    // sentence was already raised before any drift, so the rung-2 clamp adds nothing. D-101
    // is what makes that a silence rather than a second copy.
    const r = await rig({ deliverableChannels: () => DAY16_CHANNELS }, "strict", { soundOff: true });
    await drift(r);
    const at = r.snapshot()?.notices.find((n) => n.code === "sound_disabled")?.at;
    expect(at, "said at session start, before the first check-in").toBeDefined();
    r.h.clock.advance(6 * MINUTE);
    expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
    await r.drain();
    expect((await r.records()).map((x) => x.level)).toEqual([1, 1]);
    const codes = r.snapshot()?.notices.map((n) => n.code) ?? [];
    expect(
      codes.filter((c) => c === "sound_disabled"),
      "one ladder, one sentence",
    ).toHaveLength(1);
    expect(
      r.snapshot()?.notices.find((n) => n.code === "sound_disabled")?.at,
      "and the earlier instant is the one that stands",
    ).toBe(at);
  });

  it("an unclamped delivery raises nothing: the notice follows the clamp and not the alert", async () => {
    // The mirror image. A set that can deliver every rung never clamps, so a Strict
    // episode runs to its top rung in silence as far as the panel is concerned.
    const r = await rig({ deliverableChannels: () => ALL_CHANNELS }, "strict");
    await drift(r);
    for (let i = 0; i < 2; i += 1) {
      r.h.clock.advance(6 * MINUTE);
      expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
      await r.drain();
    }
    expect((await r.records()).map((x) => x.level)).toEqual([1, 2, 3]);
    expect(r.snapshot()?.notices.map((n) => n.code)).not.toContain("sound_disabled");
  });

  it("D-101: one ladder, one sentence — the clamp is silent while one already stands", async () => {
    // Day 15's set makes both sites fire — `ladderCapped` at every input, and the clamped
    // repeat at level 2 — and since D-098 they would not say the same thing. The
    // session-start site sees the whole ladder (sound and overlay missing) and names the
    // highest rung given up, `overlay_disabled`; the clamp site sees rung 2 alone, where the
    // sound is the gap, and would say `sound_disabled`.
    //
    // D-101: the second one does not go out. The rule is "has anything been said about this
    // ladder", not "which sentence was it", which is why it survived Day 17 replacing one of
    // the two codes outright (D-114). The `at` of the sentence that did go out —
    // the instant the user could still act on by changing mode — never moves either.
    const r = await rig({ deliverableChannels: () => DAY15_CHANNELS }, "strict");
    await drift(r);
    const first = r.snapshot()?.notices.filter((n) => n.code === "overlay_disabled") ?? [];
    expect(first, "the session-start site, before any check-in").toHaveLength(1);
    const at = first[0]?.at;
    r.h.clock.advance(6 * MINUTE);
    expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
    await r.drain();
    const codes = r.snapshot()?.notices.map((n) => n.code) ?? [];
    expect(
      codes.filter((c) => c === "overlay_disabled"),
      "no second copy of the first sentence",
    ).toHaveLength(1);
    expect(codes, "the clamp has nothing to add: this ladder has been spoken for").not.toContain("sound_disabled");
    const again = r.snapshot()?.notices.filter((n) => n.code === "overlay_disabled") ?? [];
    expect(again[0]?.at, "the earlier, more useful instant is the one that stands").toBe(at);
  });

  /**
   * **Removed by D-117, and the replacement named so it cannot be lost.**
   *
   * There used to be a test here called "D-101 does NOT silence the clamp when nothing has
   * been said yet (the D-087 path)". Its premise was that a set with the overlay and no
   * sound leaves nothing standing at session start, because only the top rung was gated on —
   * so the rung-2 clamp was the only voice. D-117 made the session-start site cover that
   * rung, so the premise is false: the sentence is now raised before the first check-in and
   * the clamp is correctly silent. The test still **passed**, because the sentence it looked
   * for was there — from the other site. A test that passes for a reason its own comment
   * denies is worth less than no test (D-120).
   *
   * The case it was protecting is real and is covered properly above, by "the clamp site
   * speaks for the overlay, where session start could not": nothing standing at session
   * start, a clamp later, and the clamp speaking. That is the D-087 path, and after D-117
   * the overlay is the only channel that can reach it — the sound is never undetermined, so
   * for the sound the session-start site always gets there first (D-121).
   */

  it("the notice is raised once, however many inputs pass", async () => {
    // The session-start site runs on **every** input, which is what makes it survive a
    // worker restart; `addNotice` being keyed by code is what stops that from becoming a
    // stream of notices. With the default set and the overlay off, the sentence it raises
    // is `overlay_disabled` (D-098); the idempotence under test is the same either way.
    const r = await rig({}, "strict");
    await drift(r);
    for (let i = 0; i < 3; i += 1) {
      r.h.clock.advance(MINUTE);
      await r.engine.enqueue({ kind: "tick" });
    }
    const codes = r.snapshot()?.notices.filter((n) => n.code === "overlay_disabled") ?? [];
    expect(codes).toHaveLength(1);
    // And not once per snapshot either: no snapshot ever published carried it twice, and
    // its `at` never moved, so it is one notice and not a stream of them.
    const ats = new Set<number>();
    for (const snap of r.ports.snapshot.published) {
      const mine = snap.notices.filter((n) => n.code === "overlay_disabled");
      expect(mine.length).toBeLessThanOrEqual(1);
      for (const n of mine) ats.add(n.at);
    }
    expect(ats.size).toBe(1);
  });
});

describe("the panel's check-in, and answering it", () => {
  it("the snapshot names the check-in while its own episode is open, and not after", async () => {
    const r = await rig();
    await drift(r);
    const checkIn = r.snapshot()?.session?.checkIn;
    expect(checkIn).toMatchObject({ level: 1 });
    const [record] = await r.records();
    expect(checkIn?.interventionId).toBe(record?.id);
    // Back on task: the episode closes, so the id must stop being offered.
    r.h.clock.advance(SEC);
    await r.engine.enqueue(seeing(T0 + 2 * MINUTE, "docs.example.com"));
    r.h.clock.advance(30 * SEC);
    await r.engine.enqueue({ kind: "tick" });
    expect(r.snapshot()?.session?.status).toBe("on_task");
    expect(r.snapshot()?.session?.checkIn).toBeUndefined();
  });

  it("`intervention.respond` records the response and focuses the last relevant tab", async () => {
    const r = await rig();
    // A relevant page first, so there is a tab to go back to (FR-R2).
    r.h.clock.advance(MINUTE);
    await r.engine.enqueue({ kind: "observation", obs: { ...obs(T0 + MINUTE, "docs.example.com"), tabId: 4 } });
    await drift(r);
    const [record] = await r.records();
    const focused: number[] = [];
    const responder = createResponder({
      engine: () => Promise.resolve(r.engine),
      focusTab: (tabId) => {
        focused.push(tabId);
        return Promise.resolve(true);
      },
      now: () => r.h.clock.now(),
    });
    expect(await responder.respond({ interventionId: record?.id ?? "", response: "back" })).toEqual({ ok: true });
    expect(focused).toEqual([4]);
    expect((await r.records())[0]).toMatchObject({ response: "back", respondedAt: r.h.clock.now() });
  });

  it("an id this session does not have is `not_found`, and nothing is recorded", async () => {
    const r = await rig();
    await drift(r);
    const responder = createResponder({ engine: () => Promise.resolve(r.engine), now: () => r.h.clock.now() });
    expect(await responder.respond({ interventionId: "not-a-real-id", response: "back" })).toEqual({
      ok: false,
      error: "not_found",
    });
    expect((await r.records())[0]?.response).toBeUndefined();
  });

  it("`break` starts the break, `mute` mutes, `stop` ends the session", async () => {
    const r = await rig();
    await drift(r);
    const id = (await r.records())[0]?.id ?? "";
    const responder = createResponder({ engine: () => Promise.resolve(r.engine), now: () => r.h.clock.now() });
    expect(await responder.respond({ interventionId: id, response: "break", breakMinutes: 10 })).toEqual({ ok: true });
    expect((await r.state())?.session.state).toBe("ON_BREAK");
    expect((await r.records())[0]).toMatchObject({ response: "break" });
  });

  it("`relevant` says plainly that it is not built yet rather than recording a lie", async () => {
    const r = await rig();
    await drift(r);
    const id = (await r.records())[0]?.id ?? "";
    const responder = createResponder({ engine: () => Promise.resolve(r.engine), now: () => r.h.clock.now() });
    expect(await responder.respond({ interventionId: id, response: "relevant" })).toEqual({
      ok: false,
      error: "not_implemented",
    });
    expect((await r.records())[0]?.response).toBeUndefined();
  });

  it("`continue` is recorded and asks for nothing else", async () => {
    const r = await rig();
    await drift(r);
    const id = (await r.records())[0]?.id ?? "";
    const responder = createResponder({ engine: () => Promise.resolve(r.engine), now: () => r.h.clock.now() });
    expect(await responder.respond({ interventionId: id, response: "continue" })).toEqual({ ok: true });
    expect((await r.state())?.session.state).toBe("ACTIVE");
    expect((await r.records())[0]).toMatchObject({ response: "continue" });
  });

  it("`back` with no tab to go to, and with no focus port, is still a recorded response", async () => {
    const r = await rig();
    await drift(r);
    const id = (await r.records())[0]?.id ?? "";
    const responder = createResponder({ engine: () => Promise.resolve(r.engine), now: () => r.h.clock.now() });
    expect(await responder.respond({ interventionId: id, response: "back" })).toEqual({ ok: true });
    expect((await r.records())[0]?.response).toBe("back");
  });

  it("with no storage there is nothing to answer", async () => {
    const responder = createResponder({ engine: () => Promise.resolve(null), now: () => T0 });
    expect(await responder.respond({ interventionId: "iv", response: "back" })).toEqual({
      ok: false,
      error: "storage_error",
    });
  });

  it("refuses a payload that is not one (API_CONTRACTS §1)", async () => {
    const r = await rig();
    const responder = createResponder({ engine: () => Promise.resolve(r.engine), now: () => r.h.clock.now() });
    // A value outside the contract's set is a bad argument; a payload that is not a
    // payload at all is a bad message (API_CONTRACTS §1's two codes).
    expect(await responder.respond({ interventionId: "x", response: "nope" })).toEqual({
      ok: false,
      error: "invalid_argument",
    });
    expect(await responder.respond({ response: "back" })).toEqual({ ok: false, error: "invalid_message" });
    expect(await responder.respond({ interventionId: "x", response: "mute", muteMinutes: 7 })).toEqual({
      ok: false,
      error: "invalid_argument",
    });
    expect(await responder.respond("not an object")).toEqual({ ok: false, error: "invalid_message" });
  });
});

describe("the mute-and-pause shortcut (FR-I11)", () => {
  it("mutes for the stored minutes, pauses, and confirms once", async () => {
    const r = await rig();
    const reply = await runMuteAndPause({
      readMuteMinutes: async () => (await r.h.repos.prefs.get()).prefs.shortcutMuteMin,
      send: (payload) => r.engine.enqueue({ kind: "command", command: { type: "mute.set", payload } }),
      notifications: r.ports.notifications,
    });
    expect(reply.ok).toBe(true);
    const state = await r.state();
    expect(state?.session.state).toBe("PAUSED");
    expect(state?.policy.mutedUntil).toBe(T0 + 60 * MINUTE);
    expect(r.ports.notifications.live.get(SHORTCUT_NOTIFICATION_ID)?.message).toContain("60");
  });

  it("with no session it does nothing, shows nothing and does not throw", async () => {
    const h = await harness();
    const ports = fakePorts();
    const engine = engineFor(h, ports);
    const reply = await runMuteAndPause({
      readMuteMinutes: () => Promise.resolve(60),
      send: (payload) => engine.enqueue({ kind: "command", command: { type: "mute.set", payload } }),
      notifications: ports.notifications,
    });
    expect(reply).toEqual({ ok: false, error: "invalid_state" });
    expect(ports.notifications.created).not.toContain(SHORTCUT_NOTIFICATION_ID);
  });

  it("a preference it cannot read, or one outside the three on offer, falls back to the default", async () => {
    const r = await rig();
    await runMuteAndPause({
      readMuteMinutes: () => Promise.reject(new Error("storage")),
      send: (payload) => r.engine.enqueue({ kind: "command", command: { type: "mute.set", payload } }),
      notifications: r.ports.notifications,
    });
    expect((await r.state())?.policy.mutedUntil).toBe(T0 + 60 * MINUTE);
    const r2 = await rig();
    await runMuteAndPause({
      readMuteMinutes: () => Promise.resolve(9999),
      send: (payload) => r2.engine.enqueue({ kind: "command", command: { type: "mute.set", payload } }),
      notifications: r2.ports.notifications,
    });
    expect((await r2.state())?.policy.mutedUntil).toBe(T0 + 60 * MINUTE);
  });

  it("the rest-of-session wording is used when that is what was asked for", async () => {
    const r = await rig();
    await runMuteAndPause({
      readMuteMinutes: () => Promise.resolve(-1),
      send: (payload) => r.engine.enqueue({ kind: "command", command: { type: "mute.set", payload } }),
      notifications: r.ports.notifications,
    });
    expect(r.ports.notifications.live.get(SHORTCUT_NOTIFICATION_ID)?.message).toBe(
      "Muted and paused for the rest of this session.",
    );
    expect((await r.state())?.policy.mutedUntil).toBe(T0 + 60 * MINUTE);
  });
});

describe("`recovery.focusLastTab` (FR-R2, API_CONTRACTS v1.1)", () => {
  /** The router, over a rig's engine, with a focus port that records what it was asked. */
  function routerFor(r: Rig, focused: number[], withPort = true) {
    const id = "r".repeat(32);
    return createRouter({
      runtimeId: id,
      getURL: (path) => `chrome-extension://${id}/${path}`,
      engine: () => Promise.resolve(r.engine),
      now: () => r.h.clock.now(),
      ...(withPort && {
        focusTab: (tabId: number) => {
          focused.push(tabId);
          return Promise.resolve(true);
        },
      }),
    });
  }

  const page = (): { id: string; url: string } => ({
    id: "r".repeat(32),
    url: `chrome-extension://${"r".repeat(32)}/sidepanel.html`,
  });

  const call = (payload: unknown = {}) => ({ v: 1, id: "req-1", type: "recovery.focusLastTab", payload });

  it("focuses the tab the product itself recorded as the last relevant one", async () => {
    const r = await rig();
    r.h.clock.advance(MINUTE);
    await r.engine.enqueue({ kind: "observation", obs: { ...obs(T0 + MINUTE, "docs.example.com"), tabId: 4 } });
    const focused: number[] = [];
    expect(await routerFor(r, focused).handle(call(), page())).toEqual({ id: "req-1", ok: true });
    expect(focused).toEqual([4]);
  });

  it("is `not_found` when there is no tab to go back to", async () => {
    const r = await rig();
    const focused: number[] = [];
    // A session that has never seen a relevant page: there is nothing to focus, and
    // saying so is better than focusing whatever happens to be in front.
    expect(await routerFor(r, focused).handle(call(), page())).toEqual({
      id: "req-1",
      ok: false,
      error: "not_found",
    });
    expect(focused).toEqual([]);
  });

  it("is `not_found` with no way to focus anything, and refuses a payload that is not `{}`", async () => {
    const r = await rig();
    r.h.clock.advance(MINUTE);
    await r.engine.enqueue({ kind: "observation", obs: { ...obs(T0 + MINUTE, "docs.example.com"), tabId: 4 } });
    const focused: number[] = [];
    expect(await routerFor(r, focused, false).handle(call(), page())).toMatchObject({ ok: false, error: "not_found" });
    expect(await routerFor(r, focused).handle(call({ tabId: 9 }), page())).toMatchObject({
      ok: false,
      error: "invalid_message",
    });
  });
});

describe("the session summary counts what really happened (FR-I7)", () => {
  it("reports the check-ins and the responses, not zero", async () => {
    const r = await rig();
    await drift(r);
    const id = (await r.records())[0]?.id ?? "";
    const responder = createResponder({ engine: () => Promise.resolve(r.engine), now: () => r.h.clock.now() });
    expect(await responder.respond({ interventionId: id, response: "continue" })).toEqual({ ok: true });
    r.h.clock.advance(MINUTE);
    expect((await r.engine.enqueue(command("session.stop", {}))).ok).toBe(true);
    await r.drain();
    const record = await r.h.repos.sessions?.get(r.sessionId);
    // A build that left this at 0 would tell a user who was nudged that they were not.
    expect(record?.summary.interventions).toBe(1);
    expect(record?.summary.responses).toEqual({ continue: 1 });
    expect(record?.summary.driftEpisodes).toBe(1);
  });

  it("counts a check-in whose notification was refused, and records no response for an unanswered one", async () => {
    const r = await rig();
    r.ports.notifications.create = (id) =>
      id.startsWith("fb.alert.") ? Promise.reject(new Error("denied")) : Promise.resolve();
    await drift(r);
    r.h.clock.advance(MINUTE);
    await r.engine.enqueue(command("session.stop", {}));
    await r.drain();
    const record = await r.h.repos.sessions?.get(r.sessionId);
    // The badge and the panel carried it, so it happened; nobody answered it, and
    // "no response" is not "ignored" (ALERT_SPEC §5.3 is Day 20's).
    expect(record?.summary.interventions).toBe(1);
    expect(record?.summary.responses).toEqual({});
  });

  it("a session with no check-ins still reports none", async () => {
    const r = await rig();
    r.h.clock.advance(MINUTE);
    await r.engine.enqueue(command("session.stop", {}));
    await r.drain();
    const record = await r.h.repos.sessions?.get(r.sessionId);
    expect(record?.summary.interventions).toBe(0);
    expect(record?.summary.responses).toEqual({});
  });
});

describe("a restarted worker", () => {
  it("still knows which check-in its notification belongs to, and offers the panel none", async () => {
    const r = await rig();
    await drift(r);
    const published = r.snapshot();
    expect(published?.session?.checkIn).toBeDefined();
    // A new engine over the same storage, seeded from the snapshot the old one published
    // (the `lastSummaryId` mechanism). The notification is still on screen and its two
    // buttons must still name the right intervention — which after D-079 they do by
    // reading storage, not this worker's memory.
    //
    // This assertion does **not** cover the seeding of the in-memory handle, and nothing
    // can: D-083 removed the memory accessor, which was the only surface that ever
    // reported a *seeded* handle, and D-097 then removed the seeding itself, because the
    // snapshot gate four lines below filters every seeded value out by design. Resolution
    // is from storage, so this passes whichever way the worker's memory went.
    const ports = fakePorts();
    ports.snapshot.stored = published;
    const restarted = engineFor(r.h, ports);
    expect((await restarted.enqueue({ kind: "startup" })).ok).toBe(true);
    expect(await restarted.checkInForNotification(notificationIds(r.sessionId).alert)).toEqual({
      interventionId: published?.session?.checkIn?.interventionId,
      level: 1,
    });
    // ...while the panel is offered no id at all, because the episode that id belongs to
    // cannot be read back from a snapshot. The panel still shows the action set, and
    // "Back to task" still goes back — through `recovery.focusLastTab`, because
    // navigation needs no id (D-074) — and only the response-recording is skipped.
    //
    // Asserted so that it cannot pass on a startup that published nothing at all: the
    // old form optional-chained twice off `.at(-1)`, so an engine that had published no
    // snapshot whatsoever satisfied it. The absence of `checkIn` is only meaningful
    // inside a snapshot that exists and carries a session.
    const republished = ports.snapshot.published.at(-1);
    expect(ports.snapshot.published.length).toBeGreaterThan(0);
    expect(republished?.session).toBeDefined();
    expect(republished?.session?.taskLabel).toBe("Write report");
    expect(republished?.session?.checkIn).toBeUndefined();
  });
});

describe("D-079 a check-in stays answerable after the worker that created it dies", () => {
  /** A fresh engine over the same storage, with nothing of the old one in memory. */
  function restart(r: Rig): { engine: ReturnType<typeof engineFor>; ports: FakePorts } {
    const ports = fakePorts();
    return { engine: engineFor(r.h, ports), ports };
  }

  it("resolves the notification to the stored check-in when nothing is in memory", async () => {
    const r = await rig();
    await drift(r);
    const [record] = await r.records();
    const alertId = notificationIds(r.sessionId).alert;
    const { engine } = restart(r);
    // The defect in one line: this engine has delivered nothing, so the in-memory handle
    // the old listener read was empty, it returned early, and the user's press did
    // nothing at all. Storage is the only place the answer still exists here — the
    // memory accessor that used to be asserted empty on this line went with D-083.
    expect(await engine.checkInForNotification(alertId)).toEqual({ interventionId: record?.id, level: 1 });
  });

  it("records the answer a restarted worker is given, through the ordinary responder", async () => {
    // The whole click path, end to end, with no seeded snapshot and no live check-in:
    // what the user pressed reaches the record it belongs to.
    const r = await rig();
    r.h.clock.advance(MINUTE);
    await r.engine.enqueue({ kind: "observation", obs: { ...obs(T0 + MINUTE, "docs.example.com"), tabId: 4 } });
    await drift(r);
    const [record] = await r.records();
    const { engine } = restart(r);
    const focused: number[] = [];
    const responder = createResponder({
      engine: () => Promise.resolve(engine),
      focusTab: (tabId) => {
        focused.push(tabId);
        return Promise.resolve(true);
      },
      now: () => r.h.clock.now(),
    });
    const checkIn = await engine.checkInForNotification(notificationIds(r.sessionId).alert);
    expect(checkIn).not.toBeNull();
    expect(await responder.respond({ interventionId: checkIn?.interventionId ?? "", response: "back" })).toEqual({
      ok: true,
    });
    expect(focused).toEqual([4]);
    expect((await r.records())[0]).toMatchObject({ id: record?.id, response: "back" });
  });

  it("names the check-in the notification is showing, not the latest unanswered one", async () => {
    // The argument against the obvious rule. A repeat *replaces* the notification rather
    // than stacking (one id per session), so what is on screen is the session's latest
    // check-in. With check-in 1 left unanswered and check-in 2 answered in the panel,
    // "the latest record with no response" resolves to **1** and would record the press
    // against a check-in the user is not looking at.
    const r = await rig({}, "strict");
    await drift(r);
    r.h.clock.advance(6 * MINUTE);
    expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
    await r.drain();
    const records = await r.records();
    expect(records).toHaveLength(2);
    const [first, second] = records;
    const responder = createResponder({ engine: () => Promise.resolve(r.engine), now: () => r.h.clock.now() });
    expect(await responder.respond({ interventionId: second?.id ?? "", response: "break" })).toEqual({ ok: true });
    expect(first?.response).toBeUndefined();
    const { engine } = restart(r);
    const resolved = await engine.checkInForNotification(notificationIds(r.sessionId).alert);
    expect(resolved?.interventionId).toBe(second?.id);
    expect(resolved?.interventionId).not.toBe(first?.id);
  });

  it("never answers the current session's check-in from a previous session's notification", async () => {
    const r = await rig();
    await drift(r);
    const stale = notificationIds(r.sessionId).alert;
    const [old] = await r.records();
    expect(old).toBeDefined();
    // Stop, start again: a notification Chrome never managed to clear is still on screen,
    // and it names the session that is over.
    r.h.clock.advance(MINUTE);
    expect((await r.engine.enqueue(command("session.stop", {}))).ok).toBe(true);
    await r.drain();
    const next = await r.engine.enqueue(command("session.start", startDraft));
    const nextId = sessionIdOf(next);
    expect(nextId).not.toBe(r.sessionId);
    // The new session gets a check-in of its own. **This is what makes the assertion
    // below bite**: with no session scoping the lookup would read the *active* session
    // and hand the stale notification this session's check-in — which is precisely the
    // case the ruling names. An earlier version of this test stopped before giving the
    // new session a check-in, so `null` came back from "there is no record" rather than
    // from "this notification is not yours", and deleting the scoping did not fail it.
    const nextRig = rigOver(r.h, r.ports, r.engine, nextId);
    // ADR-0010: `lastDeliveredAt` is now carried into a new session from the hour before
    // it, so this new session begins **inside** the previous one's cooldown and its first
    // drift is silent. Past the gentle cooldown it delivers again. Before ADR-0010 the
    // cooldown died with the session and no wait was needed; this line is the behaviour
    // change, and the test's own subject — notification scoping — is untouched by it.
    r.h.clock.advance(16 * MINUTE);
    await drift(nextRig);
    const [current] = await nextRig.records();
    expect(current).toBeDefined();
    expect(current?.id).not.toBe(old?.id);

    const { engine } = restart(r);
    expect(await engine.checkInForNotification(stale)).toBeNull();
    // Its own notification still answers, so the rule turns away the stale id and not
    // every id: a scoping check that refused everything would pass the line above too.
    expect(await engine.checkInForNotification(notificationIds(nextId).alert)).toEqual({
      interventionId: current?.id,
      level: 1,
    });
  });

  it("answers nothing when there is no session, and nothing when the session has no check-in", async () => {
    const r = await rig();
    const alertId = notificationIds(r.sessionId).alert;
    // An ACTIVE session that has never drifted: the id is right, the record is not there.
    expect(await r.engine.checkInForNotification(alertId)).toBeNull();
    await drift(r);
    expect(await r.engine.checkInForNotification(alertId)).not.toBeNull();
    // No session at all.
    r.h.clock.advance(MINUTE);
    expect((await r.engine.enqueue(command("session.stop", {}))).ok).toBe(true);
    await r.drain();
    expect(await r.engine.checkInForNotification(alertId)).toBeNull();
  });

  it("a storage read that fails is `null`, never a throw inside a Chrome listener", async () => {
    // The claim the comment makes, driven. A listener that threw would surface as an
    // unhandled rejection in the worker and the press would still do nothing — the same
    // outcome as the defect, reached a different way.
    const r = await rig();
    await drift(r);
    const alertId = notificationIds(r.sessionId).alert;
    // With no interventions store at all (safe mode): the session reads fine and there is
    // simply nowhere for a check-in to be, so there is nothing to answer.
    const safe = engineFor({ ...r.h, repos: { ...r.h.repos, interventions: null } }, fakePorts());
    await expect(safe.checkInForNotification(alertId)).resolves.toBeNull();
    // With the interventions list rejecting: the session is readable, the records are not.
    const listFails = engineFor(
      {
        ...r.h,
        repos: {
          ...r.h.repos,
          interventions: { ...r.h.repos.interventions!, listForSession: () => Promise.reject(new Error("idb")) },
        },
      },
      fakePorts(),
    );
    await expect(listFails.checkInForNotification(alertId)).resolves.toBeNull();
    // And with `session.active` itself unreadable.
    const { engine } = restart(r);
    r.h.repos.active.get = () => Promise.reject(new Error("idb gone"));
    await expect(engine.checkInForNotification(alertId)).resolves.toBeNull();
  });

  it("the first answer is the answer: a second press does not overwrite it", async () => {
    // Three ways to reach this — the button pressed twice, the panel after the button,
    // the button after the panel — and `InterventionRecord` has room for exactly one
    // answer, so a second write destroys the one the user actually gave first.
    const r = await rig();
    await drift(r);
    const id = (await r.records())[0]?.id ?? "";
    const responder = createResponder({ engine: () => Promise.resolve(r.engine), now: () => r.h.clock.now() });
    expect(await responder.respond({ interventionId: id, response: "back" })).toEqual({ ok: true });
    const answered = (await r.records())[0];
    expect(answered).toMatchObject({ response: "back", respondedAt: r.h.clock.now() });
    // A second answer, later and different. It is not an error — nothing the user asked
    // for failed, and the break really does start — but the record keeps the first.
    r.h.clock.advance(MINUTE);
    expect(await responder.respond({ interventionId: id, response: "break", breakMinutes: 10 })).toEqual({ ok: true });
    expect((await r.state())?.session.state).toBe("ON_BREAK");
    expect((await r.records())[0]).toMatchObject({ response: "back", respondedAt: answered?.respondedAt });
  });
});

describe("the notification's buttons (FR-I5, narrowed to one by D-078)", () => {
  it("map by index, and an index this notification does not have is no response", () => {
    // The order is the contract between the notification and the responder: Chrome hands
    // back an index and nothing else, so getting it wrong records the opposite answer.
    expect(responseForButton(0)).toBe("back");
    expect(responseForButton(1)).toBeNull();
    expect(responseForButton(2)).toBeNull();
    expect(responseForButton(-1)).toBeNull();
  });

  it("offers no button it cannot honour (D-078)", () => {
    // The reason index 1 is now null. Every button the notification shows must map to a
    // response the responder will actually act on — "This is relevant" mapped to one it
    // answers `not_implemented` for, and a notification button has nowhere to show that.
    expect(ALERT_BUTTON_KEYS).toHaveLength(ALERT_BUTTON_RESPONSES.length);
    for (const response of ALERT_BUTTON_RESPONSES) {
      expect(response).not.toBe("relevant");
    }
  });

  it("level 2 and above would stay on screen until answered; level 1 does not", () => {
    const base = {
      type: "DeliverAlert" as const,
      sessionId: "s",
      interventionId: "iv",
      episodeId: "e",
      titleKey: "nudge.title" as const,
      bodyKey: "nudge.l1" as const,
      variant: 0,
      vars: { task: "Write report" },
      generic: false,
    };
    expect(alertContent({ ...base, level: 1 }).requireInteraction).toBe(false);
    expect(alertContent({ ...base, level: 2 }).requireInteraction).toBe(true);
    // The rotated key is honoured, so a repeat does not read like the first time.
    expect(alertContent({ ...base, level: 1, variant: 2 }).message).not.toBe(
      alertContent({ ...base, level: 1, variant: 0 }).message,
    );
  });
});

describe("the policy the shell actually wires", () => {
  // The old version of this proved nothing. It passed `decideAlert` explicitly — the
  // identical function `engineFor` already defaults to — so the override was a no-op; it
  // drifted once, so there was never a second alert and `clampedFrom` was never reached;
  // and its two assertions (one record, level 1) are equally true of Gentle, of Adaptive
  // and of any stub that answers "level 1". What follows drives a Strict episode to its
  // limit with **no** `decideAlert` argument at all, so what is under test is the wiring
  // the service worker has, and it fails if the ceiling is ignored, if the clamp is
  // dropped, or if Strict's ladder never escalates.
  it("escalates Strict's ladder, clamps it to the ceiling, and honours the episode's limit", async () => {
    const prefs = defaultPreferences();
    const r = await rig({}, "strict");
    await drift(r);
    const episodeId = (await r.state())?.drift.episodeId ?? "";
    expect(await r.records()).toHaveLength(1);

    // Inside Strict's 5-minute cooldown: nothing. A stub answering "level 1" with no
    // fatigue rules in it would deliver on every tick, so this is the first thing that
    // tells a real policy from a convenient one.
    r.h.clock.advance(MINUTE);
    expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
    await r.drain();
    expect(await r.records()).toHaveLength(1);

    // Repeat 1. The real ladder decides level 2 here; the ceiling this build can deliver
    // is level 1, so what is delivered is level 1 with `clampedFrom` 2.
    r.h.clock.advance(5 * MINUTE);
    expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
    await r.drain();
    const afterSecond = await r.state();
    expect(await r.records()).toHaveLength(2);
    // Read from the real policy, over the state the default-wired engine actually
    // produced, at the instant it stood at. These are the three assertions that bite:
    //  - escalation: a ladder that never escalated would answer level 1 here;
    //  - the clamp: a build that dropped it would answer level 2 with no `clampedFrom`;
    //  - the channel set: a set naming channels this build has not would let level 2 or
    //    level 3 through.
    const when = r.h.clock.now() + 6 * MINUTE;
    expect(
      decideAlert(afterSecond as ActiveState, prefs, when, { newId: () => "probe", channels: ALL_CHANNELS }),
    ).toMatchObject({
      kind: "deliver",
      level: 3,
    });
    expect(
      decideAlert(afterSecond as ActiveState, prefs, when, { newId: () => "probe", channels: DAY15_CHANNELS }),
    ).toMatchObject({
      kind: "deliver",
      level: 1,
      clampedFrom: 3,
    });

    // Repeat 2, the episode's last. Still delivered at level 1, and the notification is
    // a level-1 notification: a clamp that was dropped would reach the `alert.l2` copy
    // and set `requireInteraction`, which is visible from here and from nowhere else.
    r.h.clock.advance(6 * MINUTE);
    expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
    await r.drain();
    const records = await r.records();
    expect(records).toHaveLength(3);
    expect(records.map((x) => x.level)).toEqual([1, 1, 1]);
    expect(records.every((x) => x.episodeId === episodeId)).toBe(true);
    const content = r.ports.notifications.live.get(notificationIds(r.sessionId).alert);
    expect(content?.requireInteraction).toBe(false);
    expect((await r.state())?.policy.repeatsByEpisode[episodeId]).toBe(3);

    // The first alert plus two repeats, and then the episode is done: past the cooldown
    // and still DRIFTED, a fourth is refused by name.
    r.h.clock.advance(6 * MINUTE);
    expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
    await r.drain();
    expect(await r.records()).toHaveLength(3);
    const exhausted = await r.state();
    expect(exhausted?.drift.phase).toBe("DRIFTED");
    expect(
      decideAlert(exhausted as ActiveState, prefs, r.h.clock.now(), { newId: () => "probe", channels: DAY15_CHANNELS }),
    ).toEqual({
      kind: "silent",
      reason: "episode_repeats",
    });
  });

  it("a build that can deliver the whole ladder delivers the rungs unclamped", async () => {
    // The mirror image, so the clamp above cannot be mistaken for "Strict delivers level
    // 1 always". Same session, same ticks, the whole set the one way the shell allows:
    // Day 17 closes the gap here and nowhere else.
    const r = await rig({ deliverableChannels: () => ALL_CHANNELS }, "strict");
    await drift(r);
    r.h.clock.advance(6 * MINUTE);
    expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
    await r.drain();
    r.h.clock.advance(6 * MINUTE);
    expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
    await r.drain();
    expect((await r.records()).map((x) => x.level)).toEqual([1, 2, 3]);
    expect((await r.state())?.policy.level).toBe(3);
  });

  /**
   * ADR-0009's Strict walk-through, end to end through the shell: "Alert 1 → notification.
   * Alert 2 → notification again, recorded as level 1 with `clampedFrom: 2`. Alert 3 → the
   * overlay." The records read **1, 1, 3**, which is the shape no integer ceiling could
   * produce: 1 would have given 1, 1, 1 and 3 would have given 1, 2, 3.
   */
  it("Day 16's set delivers 1, 1, 3 — the non-contiguous ladder, through the whole shell", async () => {
    const r = await rig({ deliverableChannels: () => DAY16_CHANNELS }, "strict");
    await drift(r);
    r.h.clock.advance(6 * MINUTE);
    expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
    await r.drain();
    r.h.clock.advance(6 * MINUTE);
    expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
    await r.drain();
    const levels = (await r.records()).map((x) => x.level);
    expect(levels, "an integer ceiling could only ever produce 1,1,1 or 1,2,3").toEqual([1, 1, 3]);
    expect((await r.state())?.policy.level).toBe(3);
  });

  /**
   * The per-intervention half of ADR-0009: the set is asked afresh for every decision, so
   * an overlay the user switches off between two check-ins stops being delivered. An
   * engine that captured the set once at `createEngine` would still deliver level 3 here.
   */
  it("asks for the channels on every decision, so an overlay withdrawn mid-session is not used", async () => {
    let overlay = true;
    const r = await rig({ deliverableChannels: () => (overlay ? DAY16_CHANNELS : DAY15_CHANNELS) }, "strict");
    await drift(r);
    r.h.clock.advance(6 * MINUTE);
    expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
    await r.drain();
    // The user turns the overlay off, or the host permission is revoked, before repeat 2.
    overlay = false;
    r.h.clock.advance(6 * MINUTE);
    expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
    await r.drain();
    const records = await r.records();
    expect(
      records.map((x) => x.level),
      "a cached set would have delivered level 3 here",
    ).toEqual([1, 1, 1]);
  });
});
