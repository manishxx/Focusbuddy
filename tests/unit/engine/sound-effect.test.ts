/**
 * AUDIO_SPEC §4: the sound as a **delivery effect**, and the hole at rung 2 being closed.
 *
 * It mirrors `overlay-effect.test.ts` because `PlaySound` mirrors `ShowOverlay` — one
 * `confirm` carrying both facts, `deliveredVia` stating what actually carried the check-in
 * rather than what the policy decided (D-088, D-093).
 *
 * It also asserts the part that is a *deliberate absence*. A sound is fire-and-forget: it
 * ends by itself in under a second, so nothing reconciles it against session state. ADR-0011
 * exists because the overlay's persistent on-screen presence was reconciled against
 * `pending` — which means "a delivery was attempted", never "the user has not answered yet"
 * — and that cost Day 16 its merge. There is no `removeStale` analogue here and there must
 * not be one; "the port is asked exactly once per level-2 check-in and never again" is how
 * that is asserted rather than asserted away.
 */
import { describe, expect, it } from "vitest";
import type { Observation } from "../../../src/core/observation";
import { ALL_CHANNELS, DAY16_CHANNELS } from "../policy/helpers";
import {
  command,
  engineFor,
  fakePorts,
  fakeSound,
  harness,
  sessionIdOf,
  startDraft,
  MIN,
  type FakeSound,
  type FakePorts,
  type Harness,
} from "./fakes";
import type { InterventionRecord } from "../../../src/core/types";
import type { SoundPlayResult } from "../../../src/shell/engine/ports";

const SEC = 1_000;
const DRIFT_SEC = 90;

const obs = (at: number, host = "news.example.com"): Observation => ({
  tabId: 7,
  at,
  flags: { excluded: false, internal: false, placeholder: false, ephemeral: false },
  volatile: { title: "something else", pathHint: "/watch" },
  host,
});

type Rig = {
  h: Harness;
  ports: FakePorts;
  sound: FakeSound;
  engine: ReturnType<typeof engineFor>;
  records: () => Promise<InterventionRecord[]>;
  notices: () => string[];
  diag: () => Promise<string[]>;
  drain: () => Promise<void>;
};

/** A Strict session on a build whose set includes the sound, so rung 2 is deliverable. */
async function rig(answer: SoundPlayResult = { ok: true }, channels = ALL_CHANNELS, soundEnabled = true): Promise<Rig> {
  const h = await harness();
  const current = (await h.repos.prefs.get()).prefs;
  await h.repos.prefs.put({
    ...current,
    sound: { ...current.sound, enabled: soundEnabled },
    overlay: { ...current.overlay, enabled: true },
  });
  const sound = fakeSound(answer);
  const ports = fakePorts([], undefined, sound);
  const engine = engineFor(h, ports, { deliverableChannels: () => channels });
  const reply = await engine.enqueue(
    command("session.start", { draft: { ...startDraft.draft, mode: "strict", nextStep: "Outline section 2" } }),
  );
  expect(reply.ok).toBe(true);
  const sessionId = sessionIdOf(reply);
  return {
    h,
    ports,
    sound,
    engine,
    records: () => h.repos.interventions?.listForSession(sessionId) ?? Promise.resolve([]),
    notices: () => (ports.snapshot.published.at(-1)?.notices ?? []).map((n) => n.code),
    diag: async () => (await h.repos.diag?.list())?.map((d) => d.code) ?? [],
    drain: () => engine.run(() => Promise.resolve(undefined)),
  };
}

/** One drift, then one repeat, so Strict's ladder reaches rung 2. */
async function driftToLevelTwo(r: Rig): Promise<void> {
  const at = r.h.clock.now();
  r.h.clock.advance(MIN);
  expect((await r.engine.enqueue({ kind: "observation", obs: obs(at + MIN) })).ok).toBe(true);
  r.h.clock.advance(DRIFT_SEC * SEC);
  expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
  await r.drain();
  r.h.clock.advance(6 * MIN);
  expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
  await r.drain();
}

describe("AC-1: a level-2 check-in plays a sound and records it", () => {
  it("asks the sound port exactly once, for the level-2 check-in and no other", async () => {
    const r = await rig();
    await driftToLevelTwo(r);
    expect((await r.records()).map((x) => x.level)).toEqual([1, 2]);
    // Rung 1 is a notification and rung 3 names the overlay, not the sound (RUNG_CHANNELS
    // is not cumulative, ADR-0009). So exactly one play for two check-ins.
    expect(r.sound.plays).toBe(1);
  });

  it("records `sound` in deliveredVia when the sound really played", async () => {
    const r = await rig();
    await driftToLevelTwo(r);
    const records = await r.records();
    expect(records[1]?.deliveredVia).toEqual(["badge", "panel", "notification", "sound"]);
    expect(records[0]?.deliveredVia, "and rung 1 claims nothing of the sort").toEqual([
      "badge",
      "panel",
      "notification",
    ]);
  });

  it("records a level-2 decision with NO `sound` when the sound was refused", async () => {
    // D-088: `level` is the decision and `deliveredVia` is the fact. The notification
    // carried this check-in, the sound did not, and the record says both. It is not a
    // `failed` outcome — a check-in really happened and the cap is really spent.
    const r = await rig({ ok: false, refusal: "unavailable" });
    await driftToLevelTwo(r);
    const record = (await r.records())[1];
    expect(record?.level).toBe(2);
    expect(record?.deliveredVia).toEqual(["badge", "panel", "notification"]);
    expect(record?.deliveredVia).not.toContain("sound");
    expect(await r.diag()).toContain("E_SOUND_UNAVAILABLE");
  });

  it("writes exactly one record for a level-2 check-in, not one per effect", async () => {
    // D-093's mechanism, on this rung: two effects, one `pending`, one `confirm`. If both
    // `DeliverAlert` and `PlaySound` queued a confirm, the first would settle `pending` and
    // the second would be a silent no-op — which is exactly how the overlay's outcome used
    // to be lost.
    const r = await rig();
    await driftToLevelTwo(r);
    const records = await r.records();
    expect(records).toHaveLength(2);
    expect(new Set(records.map((x) => x.id)).size).toBe(2);
  });

  it("still spends the cap and moves the ladder when the sound is refused", async () => {
    const r = await rig({ ok: false, refusal: "failed" });
    await driftToLevelTwo(r);
    const read = await r.h.repos.active.get();
    const state = "state" in read ? read.state : null;
    expect(state?.policy.sessionCount).toBe(2);
    expect(state?.policy.level).toBe(2);
  });

  it("a build with no sound port delivers the notification and claims no sound", async () => {
    // Every build before Day 17. A missing port is not a refusal and earns no notice:
    // there is nothing to tell a user about a channel this build never had (D-088).
    const h = await harness();
    const ports = fakePorts();
    const engine = engineFor(h, ports, { deliverableChannels: () => ALL_CHANNELS });
    const reply = await engine.enqueue(command("session.start", { draft: { ...startDraft.draft, mode: "strict" } }));
    const sessionId = sessionIdOf(reply);
    const r: Rig = {
      h,
      ports,
      sound: fakeSound(),
      engine,
      records: () => h.repos.interventions?.listForSession(sessionId) ?? Promise.resolve([]),
      notices: () => (ports.snapshot.published.at(-1)?.notices ?? []).map((n) => n.code),
      diag: async () => (await h.repos.diag?.list())?.map((d) => d.code) ?? [],
      drain: () => engine.run(() => Promise.resolve(undefined)),
    };
    await driftToLevelTwo(r);
    const record = (await r.records())[1];
    expect(record?.level).toBe(2);
    expect(record?.deliveredVia).not.toContain("sound");
    expect(await r.diag()).toContain("E_SOUND_NO_PORT");
  });
});

describe("AC-2: the sound switched off clamps rung 2, with a notice", () => {
  it("clamps level 2 to level 1 and raises the ladder notice", async () => {
    // `prefs.sound.enabled` false takes `"sound"` out of the set, so rung 2 is not
    // deliverable and the decision clamps to the highest rung below it that is.
    const r = await rig({ ok: true }, DAY16_CHANNELS, false);
    await driftToLevelTwo(r);
    const records = await r.records();
    expect(
      records.map((x) => x.level),
      "rung 2 was decided and delivered as rung 1",
    ).toEqual([1, 1]);
    expect(r.sound.plays, "nothing is played for a rung that was never delivered").toBe(0);
    expect(r.notices()).toContain("alert_channel_unavailable");
  });

  it("and no sound is asked for at any rung while the preference is off", async () => {
    const r = await rig({ ok: true }, DAY16_CHANNELS, false);
    await driftToLevelTwo(r);
    r.h.clock.advance(6 * MIN);
    await r.engine.enqueue({ kind: "tick" });
    await r.drain();
    expect(r.sound.plays).toBe(0);
  });
});

describe("AC-3: a mute suppresses it", () => {
  it("a muted session decides nothing, so no sound is played", async () => {
    // ADR-0010's mute is read by the **policy**, which returns `silent("muted")` before any
    // level is decided (`alert.ts`, and the ordering test in `tests/unit/policy/order.test.ts`).
    // So there is no `DeliverAlert`, therefore no `PlaySound`, and the shell needs no
    // suppression of its own — a second answer to a settled question could only disagree
    // with the first.
    const r = await rig();
    expect((await r.engine.enqueue(command("mute.set", { minutes: 60 }))).ok).toBe(true);
    await driftToLevelTwo(r);
    expect(r.sound.plays).toBe(0);
    expect(await r.records()).toHaveLength(0);
  });

  it("and the sound returns when the mute expires", async () => {
    const r = await rig();
    expect((await r.engine.enqueue(command("mute.set", { minutes: 15 }))).ok).toBe(true);
    await driftToLevelTwo(r);
    expect(r.sound.plays).toBe(0);
    r.h.clock.advance(20 * MIN); // past the 15-minute mute
    expect((await r.engine.enqueue({ kind: "observation", obs: obs(r.h.clock.now()) })).ok).toBe(true);
    r.h.clock.advance(DRIFT_SEC * SEC);
    expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
    await r.drain();
    r.h.clock.advance(6 * MIN);
    expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
    await r.drain();
    expect(r.sound.plays).toBe(1);
  });
});

describe("the sound is fire-and-forget: nothing reconciles it (ADR-0011)", () => {
  it("is never played again after the check-in it belongs to, however much the session moves", async () => {
    // The assertion that would fail if anybody ever added a `removeStale` analogue that
    // re-asserted the sound from state. Ticks, observations, a pause and a resume all go by
    // and the count does not move: the tone ended by itself and there is nothing to restore.
    const r = await rig();
    await driftToLevelTwo(r);
    expect(r.sound.plays).toBe(1);
    for (let i = 0; i < 3; i += 1) {
      r.h.clock.advance(MIN);
      await r.engine.enqueue({ kind: "tick" });
      await r.drain();
    }
    await r.engine.enqueue(command("session.pause", {}));
    await r.drain();
    await r.engine.enqueue(command("session.resume", {}));
    await r.drain();
    expect(r.sound.plays).toBe(1);
  });

  it("answering the check-in plays nothing and takes nothing down", async () => {
    const r = await rig();
    await driftToLevelTwo(r);
    const id = (await r.records())[1]?.id ?? "";
    await r.engine.enqueue(command("intervention.respond", { interventionId: id, response: "back_to_task" }));
    await r.drain();
    expect(r.sound.plays).toBe(1);
  });
});
