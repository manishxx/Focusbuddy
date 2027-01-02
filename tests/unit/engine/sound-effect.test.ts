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
import type { DeliverableChannels } from "../../../src/core/policy";
import type { DeliveryChannel } from "../../../src/core/types";
import {
  command,
  engineFor,
  fakeOverlay,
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
    expect(r.notices()).toContain("sound_disabled");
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

/**
 * D-115: **the ladder sentence names the highest rung the user has given up**, and the one
 * case where it says nothing at all.
 *
 * Three shapes, at session start, on a Strict ladder. They are worth a block of their own
 * because Day 17 is the day they all became *reachable*: under D-098 the sound's sentence
 * was "Check-in sounds aren't in this version yet", so "sound on" was not a configuration
 * that existed, and of the three only the first could occur in a shipped build. D-114
 * replaced that code with `sound_disabled` and D-115 replaced the reasoning that depended on
 * it; these are the assertions over the result.
 *
 * The third shape is the one the day exists for. `"sound"` has been absent from every
 * shipped channel set since Day 03, which is the single fact behind B-015/D-098,
 * B-022/D-105 and D-109: with nothing able to deliver rung 2, Strict's ladder had a **hole**
 * rather than a cap and every Strict session was told about it. With both channels on there
 * is no hole, so there is nothing true to say — and a ladder with nothing wrong with it must
 * leave no diag code either, because a diag code is a recorded claim that a gap was found.
 */
describe("D-115: the sentence names the highest rung given up", () => {
  /** A Strict session at its first input, with both preferences and the set under control. */
  async function atStart(options: {
    overlayEnabled: boolean;
    soundEnabled: boolean;
    /** Defaults to the set `deliverableChannels()` really returns for those preferences. */
    channels?: DeliverableChannels;
    /** D-105: the channels this shell has not been able to ask about yet. */
    undetermined?: DeliverableChannels;
  }): Promise<{ codes: string[]; diag: string[] }> {
    const h = await harness();
    const current = (await h.repos.prefs.get()).prefs;
    await h.repos.prefs.put({
      ...current,
      overlay: { ...current.overlay, enabled: options.overlayEnabled },
      sound: { ...current.sound, enabled: options.soundEnabled },
    });
    // The set a real `deliverableChannels()` would compute from those two preferences
    // (`sw.ts`): the base three, plus the sound when it is on, plus the overlay when it is.
    // Derived rather than written out, so the fixture cannot disagree with the preferences
    // it is supposed to follow — which is how three of the D-098 cases came to be sets no
    // build could produce.
    const channels: DeliverableChannels =
      options.channels ??
      new Set<DeliveryChannel>([
        "badge",
        "panel",
        "notification",
        ...(options.soundEnabled ? (["sound"] as const) : []),
        ...(options.overlayEnabled ? (["overlay"] as const) : []),
      ]);
    const ports = fakePorts([], fakeOverlay(), fakeSound());
    const unknown = options.undetermined;
    const engine = engineFor(h, ports, {
      deliverableChannels: () => channels,
      ...(unknown !== undefined && { undeterminedChannels: () => unknown }),
    });
    const reply = await engine.enqueue(
      command("session.start", { draft: { ...startDraft.draft, mode: "strict", nextStep: "Outline section 2" } }),
    );
    expect(reply.ok).toBe(true);
    await engine.run(() => Promise.resolve(undefined));
    return {
      codes: ports.snapshot.published.at(-1)?.notices.map((n) => n.code) ?? [],
      diag: (await h.repos.diag.list()).map((d) => d.code),
    };
  }

  it("overlay off, sound on → `overlay_disabled`: rung 3 is the bigger loss", async () => {
    const r = await atStart({ overlayEnabled: false, soundEnabled: true });
    expect(r.codes).toContain("overlay_disabled");
    expect(r.codes, "rung 2 is not missing anything: the sound is on").not.toContain("sound_disabled");
  });

  it("overlay on, sound off → `sound_disabled`, at session start (D-117)", async () => {
    // **The asymmetry this test was written to record, now fixed.**
    //
    // As first written it asserted the opposite: that this user heard nothing at session
    // start and was told only at the clamp, after a check-in had already arrived without
    // its sound. That was real — the session-start gate was `ladderCapped`, which asked
    // about the **top rung alone**, and with the overlay on rung 3 was reachable, so a hole
    // at rung 2 did not count. The overlay-off user was warned before their first check-in
    // and this one only after. D-117 made the gate ask about every rung, and both users are
    // now told at the same moment.
    const r = await atStart({ overlayEnabled: true, soundEnabled: false });
    expect(r.codes).toContain("sound_disabled");
    expect(r.codes, "the overlay is on, so 'turned off' would be a lie for it").not.toContain("overlay_disabled");

    // And it still says it at the clamp's own site when that is the only voice — the
    // sentence moved earlier, it did not move elsewhere.
    const clamped = await rig({ ok: true }, DAY16_CHANNELS, false);
    await driftToLevelTwo(clamped);
    expect(
      (await clamped.records()).map((x) => x.level),
      "rung 2 was decided and clamped to rung 1",
    ).toEqual([1, 1]);
    expect(clamped.notices()).toContain("sound_disabled");
  });

  it("both off → `overlay_disabled` alone: one ladder, one sentence (D-094, D-101)", async () => {
    // The tie-break, and the case D-098's reasoning could not decide once both sentences
    // became actionable. Both are true; the overlay's is the one that goes out.
    const r = await atStart({ overlayEnabled: false, soundEnabled: false });
    expect(r.codes).toContain("overlay_disabled");
    expect(r.codes).not.toContain("sound_disabled");
    expect(r.codes.filter((c) => c === "overlay_disabled")).toHaveLength(1);
  });

  it("both on → NO notice and NO diag code at session start (D-117 made this bite)", async () => {
    const r = await atStart({ overlayEnabled: true, soundEnabled: true });
    expect(r.codes, "nothing is missing, so nothing is said").not.toContain("overlay_disabled");
    expect(r.codes).not.toContain("sound_disabled");
    expect(r.diag).not.toContain("E_SOUND_CHANNEL_ABSENT");
    expect(r.diag).not.toContain("E_OVERLAY_CHANNEL_ABSENT");
  });

  it("both on → NO notice and NO diag code THROUGH rung 2: Strict's ladder has no hole", async () => {
    // **Day 17's shape, and the acceptance for the whole day** — asserted at the rung that
    // the sound is actually about.
    //
    // **Why there are two of these, and what changed between them.** When this was written
    // the session-start version passed whether or not the sound was in the set: the gate was
    // `ladderCapped`, which asked about the top rung alone, so with the overlay on it never
    // ran and the absence of a notice said nothing about the sound. Its first negative
    // control came back `5 passed | 12 skipped`, biting nothing — which is how the vacuity
    // was found, and this test is what was written to replace it.
    //
    // D-117 then fixed the gate, and the session-start version bites too: with the sound out
    // of the set it now fails on `E_SOUND_CHANNEL_ABSENT`. So the vacuity turned out to be a
    // *symptom* of the gate bug rather than only a badly written assertion — the test could
    // not bite because the code it was about was not being consulted. Both are kept: that
    // one covers the gate, this one covers the rung.
    //
    // Here the ladder is actually walked to rung 2. With the sound in the set there is no
    // clamp, so no sentence and no recorded claim of a gap; take the sound out and rung 2
    // clamps to rung 1 and says so.
    const r = await rig({ ok: true }, ALL_CHANNELS, true);
    await driftToLevelTwo(r);
    expect(
      (await r.records()).map((x) => x.level),
      "rung 2 was decided and delivered",
    ).toEqual([1, 2]);
    expect(r.sound.plays, "and it was the sound that carried it").toBe(1);
    expect(r.notices(), "nothing is missing, so nothing is said").not.toContain("sound_disabled");
    expect(r.notices()).not.toContain("overlay_disabled");
    // The diag half matters as much as the notice half: either channel-absent code here
    // would be a recorded claim that a channel was missing from a build that has it.
    expect(await r.diag()).not.toContain("E_SOUND_CHANNEL_ABSENT");
    expect(await r.diag()).not.toContain("E_OVERLAY_CHANNEL_ABSENT");
  });

  it("an undetermined overlay does not open the gate (D-105, and B-024 from the other side)", async () => {
    // **The narrowing D-117 had to keep.** The gate is now "is any rung missing a channel",
    // which opens in more cases than "is the top rung unreachable" did — so the subtraction
    // of channels nobody has asked about yet has to happen *inside* it, not after.
    //
    // At session start there is no observation, so the overlay's per-page facts are
    // unknown. An unknown channel must not become a rung the user is told they gave up:
    // that would be B-024 approached from the other side, reporting "not yet asked" as
    // "not deliverable" — and on a ladder whose other rungs are fine it would be the only
    // thing said, so the user would be told their overlay was off when nobody had looked.
    const r = await atStart({
      overlayEnabled: true,
      soundEnabled: true,
      channels: new Set(["badge", "panel", "notification", "sound"] as const),
      undetermined: new Set(["overlay"] as const),
    });
    expect(r.codes, "nothing has been established, so nothing is claimed").not.toContain("overlay_disabled");
    expect(r.codes).not.toContain("sound_disabled");
    expect(r.diag, "and no recorded claim either").not.toContain("E_OVERLAY_CHANNEL_ABSENT");
  });

  it("but an overlay that really is absent still opens it", async () => {
    // The control for the test above, and the reason the fix is a subtraction of the
    // *undetermined* set rather than of the overlay: same build, same preference, the
    // overlay's availability determined and the answer no. The preference is on, so there
    // is no true sentence — and the diag code is the trace.
    const r = await atStart({
      overlayEnabled: true,
      soundEnabled: true,
      channels: new Set(["badge", "panel", "notification", "sound"] as const),
      undetermined: new Set(),
    });
    expect(r.diag).toContain("E_OVERLAY_CHANNEL_ABSENT");
  });

  it("sound missing from the set with the preference ON is a diag code, not a sentence", async () => {
    // The only way this happens after Day 17 is a runtime with no offscreen API, which no
    // browser that can install this extension is (`minimum_chrome_version` 120; the API
    // shipped in 109). "Turned off" would be false there, so the honest answer is the code.
    //
    // Asserted at the clamp for the same D-109 reason as the test above: the overlay is on,
    // so the top rung is reachable and the session-start site does not run.
    const r = await rig({ ok: true }, DAY16_CHANNELS, true);
    await driftToLevelTwo(r);
    expect(r.notices(), "the preference is on: that sentence would be a lie").not.toContain("sound_disabled");
    expect(await r.diag()).toContain("E_SOUND_CHANNEL_ABSENT");
  });
});
