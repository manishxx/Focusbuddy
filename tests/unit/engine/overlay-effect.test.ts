/**
 * D-093 and D-094: the overlay as a **delivery effect**, and the two notices that have
 * existed since Day 13 with nothing to raise them.
 *
 * The thing under test is the thing the old wiring could not do: an `InterventionRecord`
 * whose `deliveredVia` says whether the overlay actually ran. Driven from `onState`, the
 * overlay was shown after `confirm` had already written the record, so `"overlay"` could
 * only ever have been claimed on the strength of the decided level — the untruth D-077
 * removed. Every assertion here is about `deliveredVia` being a fact or about the notice
 * the refusal earns.
 */
import { describe, expect, it } from "vitest";
import type { Observation } from "../../../src/core/observation";
import type { DeliverableChannels } from "../../../src/core/policy";
import { ALL_CHANNELS, DAY15_CHANNELS, DAY16_CHANNELS } from "../policy/helpers";
import {
  command,
  engineFor,
  fakeOverlay,
  fakePorts,
  harness,
  sessionIdOf,
  startDraft,
  MIN,
  type FakeOverlay,
  type FakePorts,
  type Harness,
} from "./fakes";
import type { InterventionRecord } from "../../../src/core/types";
import type { OverlayShowResult } from "../../../src/shell/engine/ports";
import { reduceSession } from "../../../src/core/session";
import { recordDismissal } from "../../../src/shell/engine/dismissal";
import type { ReduceContext } from "../../../src/core/session/types";
import { createOverlayLifecycle, type OverlayLifecycle } from "../../../src/shell/adapters/overlayLifecycle";
import { pending as pendingFixture, state } from "../policy/helpers";
import { defaultPreferences } from "../../../src/core/storage/defaults";

/** The reducer context, for the two tests that drive `reduceSession` directly. */
const reduceCtx = (): ReduceContext => {
  const prefs = defaultPreferences();
  return {
    now: 1_800_000_000_000,
    privateNotifications: false,
    defaultMode: prefs.defaultMode,
    driftThresholdSec: prefs.driftThresholdSec,
    recoveryThresholdSec: prefs.recoveryThresholdSec,
    newId: () => "iv-new",
    classify: () => ({ class: "LIKELY_IRRELEVANT", reason: "not_allowed_no_match", confidence: "high" }),
  };
};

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
  overlay: FakeOverlay;
  engine: ReturnType<typeof engineFor>;
  sessionId: string;
  records: () => Promise<InterventionRecord[]>;
  snapshot: () => { notices: { code: string }[] } | undefined;
  drain: () => Promise<void>;
  /** How many writes the interventions store has taken (H2: "exactly once" is a count). */
  puts: () => number;
};

/** A Strict session on a build whose set includes the overlay, so level 3 is deliverable. */
async function rig(
  answer: OverlayShowResult = { ok: true },
  channels = DAY16_CHANNELS,
  /** D-096: `prefs.overlay.enabled`, which is what tells "turned off" from "refused". */
  overlayEnabled = false,
  /**
   * D-114: `prefs.sound.enabled`. Defaults to **off**, because every set below that lacks
   * `"sound"` is now only producible by a user who switched it off — after Day 17 the
   * channel exists, so "absent from the set" and "turned off" are the same fact, and
   * `sound_disabled` says so in words. A set that *has* the sound passes `true`.
   */
  soundEnabled = false,
): Promise<Rig> {
  const h = await harness();
  // A transparent wrapper, so a test can count writes without changing any of them.
  const writes = { n: 0 };
  const store = h.repos.interventions;
  if (store !== null) {
    h.repos.interventions = {
      ...store,
      put: (record) => {
        writes.n += 1;
        return store.put(record);
      },
    };
  }
  {
    const current = (await h.repos.prefs.get()).prefs;
    await h.repos.prefs.put({
      ...current,
      overlay: { ...current.overlay, enabled: overlayEnabled },
      sound: { ...current.sound, enabled: soundEnabled },
    });
  }
  const overlay = fakeOverlay(answer);
  const ports = fakePorts([], overlay);
  const engine = engineFor(h, ports, { deliverableChannels: () => channels });
  const reply = await engine.enqueue(
    command("session.start", { draft: { ...startDraft.draft, mode: "strict", nextStep: "Outline section 2" } }),
  );
  expect(reply.ok).toBe(true);
  const sessionId = sessionIdOf(reply);
  return {
    h,
    ports,
    overlay,
    engine,
    sessionId,
    records: () => h.repos.interventions?.listForSession(sessionId) ?? Promise.resolve([]),
    snapshot: () => ports.snapshot.published.at(-1),
    drain: () => engine.run(() => Promise.resolve(undefined)),
    puts: () => writes.n,
  };
}

/** One drift, then two repeats, so Strict's ladder reaches rung 3. */
async function driftToLevelThree(r: Rig): Promise<void> {
  const at = r.h.clock.now();
  r.h.clock.advance(MIN);
  expect((await r.engine.enqueue({ kind: "observation", obs: obs(at + MIN) })).ok).toBe(true);
  r.h.clock.advance(DRIFT_SEC * SEC);
  expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
  await r.drain();
  for (let i = 0; i < 2; i += 1) {
    r.h.clock.advance(6 * MIN);
    expect((await r.engine.enqueue({ kind: "tick" })).ok).toBe(true);
    await r.drain();
  }
}

describe("D-093 the overlay is a delivery effect", () => {
  it("asks the overlay port exactly once, for the level-3 check-in and no other", async () => {
    const r = await rig();
    await driftToLevelThree(r);
    const levels = (await r.records()).map((x) => x.level);
    expect(levels).toEqual([1, 1, 3]);
    expect(r.overlay.shown, "levels 1 and 2 are a notification; only rung 3 adds a page").toHaveLength(1);
    expect(r.overlay.shown[0]?.interventionId).toBe((await r.records())[2]?.id);
    expect(r.overlay.shown[0]?.tabId).toBe(7);
    expect(r.overlay.shown[0]?.taskLabel, "the shell resolves the copy, so it is handed the label").toBe(
      startDraft.draft.taskLabel,
    );
  });

  it("records `overlay` in deliveredVia when the overlay really ran", async () => {
    const r = await rig();
    await driftToLevelThree(r);
    const records = await r.records();
    expect(records[2]?.deliveredVia).toEqual(["badge", "panel", "notification", "overlay"]);
    // And the two below it claim nothing of the sort.
    expect(records[0]?.deliveredVia).toEqual(["badge", "panel", "notification"]);
    expect(records[1]?.deliveredVia).toEqual(["badge", "panel", "notification"]);
  });

  it("records a level-3 decision with NO `overlay` when the overlay was refused", async () => {
    // D-088, as the architect ruled it: `level` is the decision and `deliveredVia` is the
    // fact. The notification carried this check-in, the overlay did not, and the record
    // says both. It is not a `failed` outcome: a check-in really happened, the cap is
    // really spent, and calling it a failure would refund a cap the user paid.
    const r = await rig({ ok: false, refusal: "permission_missing" });
    await driftToLevelThree(r);
    const record = (await r.records())[2];
    expect(record?.level, "the policy decided rung 3 and that is what it decided").toBe(3);
    expect(record?.deliveredVia, "and this is what carried it").toEqual(["badge", "panel", "notification"]);
    expect(record?.deliveredVia).not.toContain("overlay");
  });

  it("writes exactly one record for a level-3 check-in, not one per effect", async () => {
    // The mechanism D-093 names: two effects, one `pending`, one `confirm`. If both
    // `DeliverAlert` and `ShowOverlay` queued a confirm, the first would settle `pending`
    // and the second would be a silent no-op — which is how the overlay's outcome used to
    // get lost. Three check-ins, three records, no more and no fewer.
    const r = await rig();
    await driftToLevelThree(r);
    expect(await r.records()).toHaveLength(3);
    const ids = new Set((await r.records()).map((x) => x.id));
    expect(ids.size).toBe(3);
  });

  it("still spends the cap and moves the ladder when the overlay is refused", async () => {
    const r = await rig({ ok: false, refusal: "failed" });
    await driftToLevelThree(r);
    const read = await r.h.repos.active.get();
    const state = "state" in read ? read.state : null;
    expect(state?.policy.sessionCount).toBe(3);
    expect(state?.policy.level, "the ladder reached rung 3: the decision is what it records").toBe(3);
  });

  it("a build with no overlay port delivers the notification and claims no overlay", async () => {
    // Every build before Day 16, and every test that is not about the overlay. A missing
    // port is not a refusal and earns no notice: there is nothing to tell a user about a
    // channel this build never had.
    const h = await harness();
    const ports = fakePorts();
    const engine = engineFor(h, ports, { deliverableChannels: () => DAY16_CHANNELS });
    const reply = await engine.enqueue(
      command("session.start", { draft: { ...startDraft.draft, mode: "strict", nextStep: "x" } }),
    );
    const sessionId = sessionIdOf(reply);
    const r: Rig = {
      h,
      ports,
      overlay: fakeOverlay(),
      engine,
      sessionId,
      records: () => h.repos.interventions?.listForSession(sessionId) ?? Promise.resolve([]),
      snapshot: () => ports.snapshot.published.at(-1),
      drain: () => engine.run(() => Promise.resolve(undefined)),
      puts: () => 0,
    };
    await driftToLevelThree(r);
    const record = (await r.records())[2];
    expect(record?.level).toBe(3);
    expect(record?.deliveredVia).toEqual(["badge", "panel", "notification"]);
    expect(r.snapshot()?.notices.map((n) => n.code)).not.toContain("overlay_permission_missing");
  });

  it("refuses a confirm that tries to claim the notification through extraVia", () => {
    // D-077's guard, kept, against a **live** pending so the filter is what is under test.
    // `extraVia` may only add the channels a rung introduces above level 1; the badge, the
    // panel and the notification stay the reducer's own answer, decided from the outcome
    // alone. This drives the reducer directly, naming every channel a shell could think of.
    const st = state({ mode: "strict", pending: pendingFixture({ level: 3 }) });
    const result = reduceSession(
      st,
      {
        kind: "confirm",
        interventionId: "iv0",
        outcome: "shown",
        extraVia: ["notification", "badge", "panel", "overlay", "sound", "page"],
      },
      reduceCtx(),
    );
    const written = result.effects.flatMap((e) => (e.type === "RecordIntervention" ? [e.record] : []));
    expect(written).toHaveLength(1);
    expect(
      written[0]?.deliveredVia,
      "only the rung channels above level 1 may be added, and never a duplicate",
    ).toEqual(["badge", "panel", "notification", "overlay", "sound"]);
    expect(
      written[0]?.deliveredVia.filter((c) => c === "notification"),
      "the notification appears once, from the outcome, and not because a caller asked",
    ).toHaveLength(1);
    expect(written[0]?.deliveredVia, "`page` names no rung, so it is not a channel to claim").not.toContain("page");
  });

  it("a confirm that names no open pending writes nothing, whatever it claims", () => {
    const result = reduceSession(
      state({ mode: "strict" }),
      { kind: "confirm", interventionId: "nobody", outcome: "shown", extraVia: ["overlay"] },
      reduceCtx(),
    );
    expect(result.effects).toEqual([]);
  });
});

describe("D-094 the two overlay notices start being raised", () => {
  const cases: { refusal: "permission_missing" | "unavailable_page"; code: string }[] = [
    { refusal: "permission_missing", code: "overlay_permission_missing" },
    { refusal: "unavailable_page", code: "overlay_unavailable_page" },
  ];

  for (const { refusal, code } of cases) {
    it(`raises ${code} when the adapter refuses with ${refusal}`, async () => {
      const r = await rig({ ok: false, refusal });
      await driftToLevelThree(r);
      expect(
        r.snapshot()?.notices.map((n) => n.code),
        "the panel has rendered this code since Day 13 and nothing has ever raised it",
      ).toContain(code);
    });
  }

  it("raises neither when the overlay ran", async () => {
    const r = await rig();
    await driftToLevelThree(r);
    const codes = r.snapshot()?.notices.map((n) => n.code) ?? [];
    expect(codes).not.toContain("overlay_permission_missing");
    expect(codes).not.toContain("overlay_unavailable_page");
  });

  it("raises no panel notice for the three refusals that are not about a channel", async () => {
    // `not_hardened` is our own start-up race, `failed` is a transient error, and
    // `dismissed` means the document left between the two injection calls. None of the
    // three is "a channel you could have had", and none has a code in the bank.
    for (const refusal of ["not_hardened", "failed", "dismissed"] as const) {
      const r = await rig({ ok: false, refusal });
      await driftToLevelThree(r);
      const codes = r.snapshot()?.notices.map((n) => n.code) ?? [];
      expect(codes, refusal).not.toContain("overlay_permission_missing");
      expect(codes, refusal).not.toContain("overlay_unavailable_page");
    }
  });

  it("tells a user missing both channels nothing it had to guess at", async () => {
    // Day 15's set: no sound **and** no overlay. Neither overlay *refusal* code is raised —
    // no `show()` was ever attempted, so the product does not know whether the permission is
    // missing or the page cannot host one. What it does know is `prefs.overlay.enabled`, and
    // since D-098 that is the sentence this user leads with (see the D-098 block below for
    // which code each set really earns).
    const r = await rig({ ok: true }, DAY15_CHANNELS);
    await driftToLevelThree(r);
    const codes = r.snapshot()?.notices.map((n) => n.code) ?? [];
    expect(codes).not.toContain("overlay_permission_missing");
    expect(codes).not.toContain("overlay_unavailable_page");
    // And no overlay was attempted at all: level 3 clamped to 1.
    expect(r.overlay.shown).toHaveLength(0);
    expect((await r.records()).map((x) => x.level)).toEqual([1, 1, 1]);
  });

  it("a Strict session with a hole at rung 2 is told once, and only once", async () => {
    // This set reaches rung 3 and has a hole at rung 2. It used to be told by the rung-2
    // clamp alone, because the session-start gate asked about the top rung only; since
    // D-117 the gate asks about every rung, so the sentence comes earlier — before the
    // first check-in — and D-101 keeps the clamp from repeating it. What this test has
    // always been about is the **count**, and the count is unchanged.
    const r = await rig({ ok: true }, DAY16_CHANNELS);
    await driftToLevelThree(r);
    const codes = r.snapshot()?.notices.map((n) => n.code) ?? [];
    expect(codes.filter((c) => c === "sound_disabled")).toHaveLength(1);
  });

  /**
   * **The ordinary Day 17 build: the sound on, the overlay switched off.**
   *
   * This block used to record the case as an open gap, on the grounds that the user turning
   * the overlay off "has no key in the bank at all" and that such a user would be told
   * nothing. That was already out of date when it was written — D-096 added
   * `overlay_disabled` ("Full-page reminders are turned off…") later the same day, which is
   * exactly the missing key, and the test below is the one that asserts it. Removed rather
   * than kept as history, by the same rule the architect applied to `ladderNotice`'s own
   * comment (D-115): a comment explains what the code does now, and `docs/DECISIONS/` holds
   * what it used to do.
   */
  it("says the overlay is turned off, when that is what is true (D-096)", async () => {
    // The gap this test was first written to pin: a build WITH the sound and without the
    // overlay had no true sentence, so the panel said nothing and only a diag code showed.
    // Its author stopped there and reported it, because the bank and `NoticeCode` were not
    // in its brief. The missing piece turned out not to be a guess but a boolean already in
    // scope — `prefs.overlay.enabled`. When the user has turned the overlay off, "turned
    // off" is a fact, and `overlay_disabled` says it.
    const withSound = new Set(["badge", "panel", "notification", "sound"] as const);
    const r = await rig({ ok: true }, withSound);
    await driftToLevelThree(r);
    const codes = r.snapshot()?.notices.map((n) => n.code) ?? [];
    expect(codes, "the sound is in this build, so that sentence would be false").not.toContain("sound_disabled");
    expect(codes, "and neither overlay refusal has been established: nothing was attempted").not.toContain(
      "overlay_permission_missing",
    );
    expect(codes).not.toContain("overlay_unavailable_page");
    expect(codes, "what IS true is that the user switched it off").toContain("overlay_disabled");
    // The ladder itself behaved: rung 3 clamped to 2, which is the sound's rung.
    expect((await r.records()).map((x) => x.level)).toEqual([1, 2, 2]);
  });

  it("still says nothing when the overlay is ON and the channel is absent anyway", async () => {
    // The half that genuinely cannot be named before a `ShowOverlay` is attempted: the
    // preference is on, so "turned off" is false, and whether the cause is a missing host
    // permission or a page that cannot host one varies per page and is not knowable here.
    // A diag code, and the refusal path names it exactly once a level-3 check-in is tried.
    const withSound = new Set(["badge", "panel", "notification", "sound"] as const);
    const r = await rig({ ok: true }, withSound, true);
    await driftToLevelThree(r);
    const codes = r.snapshot()?.notices.map((n) => n.code) ?? [];
    expect(codes, "the preference is on, so this would be the wrong sentence").not.toContain("overlay_disabled");
    expect(codes).not.toContain("sound_disabled");
    const diag = (await r.h.repos.diag.list()).map((d) => d.code);
    expect(diag, "the gap leaves a trace even though the panel says nothing").toContain("E_OVERLAY_CHANNEL_ABSENT");
  });

  it("a build that can deliver every rung raises no ladder notice at all", async () => {
    const r = await rig({ ok: true }, ALL_CHANNELS);
    await driftToLevelThree(r);
    expect(r.snapshot()?.notices.map((n) => n.code)).not.toContain("sound_disabled");
    expect((await r.records()).map((x) => x.level)).toEqual([1, 2, 3]);
    expect((await r.records())[2]?.deliveredVia).toContain("overlay");
  });
});

/**
 * D-115: the order of `ladderNotice`'s two branches — **the sentence names the highest rung
 * the user has given up** — over the channel sets a build can actually produce.
 *
 * D-098 ordered them by "the actionable sentence wins", which needed the sound to be
 * unimplemented: its sentence then read "Check-in sounds aren't in this version yet", true
 * and useless. Day 17 shipped the sound and D-114 replaced that code with `sound_disabled`,
 * so both sentences now name a preference the user can change and the old tie-break has no
 * content. The order is unchanged and its reason is now the ladder's own: the overlay is
 * rung 3, the sound is rung 2, and the bigger loss is the one worth a sentence.
 *
 * The four cases below are a set missing both channels and a set missing only the sound,
 * each with `prefs.overlay.enabled` both ways. The sound preference is **off** throughout,
 * because after Day 17 that is the only thing that takes `"sound"` out of a real set — which
 * is also what makes these four cases reachable at all, where under D-098 three of them
 * could only be reached by hand.
 */
describe("D-115 the notice a real build's set earns", () => {
  it("a set missing both leads with the overlay: the higher rung given up (D-115)", async () => {
    // Both sentences are true here, and `overlay_disabled` is the one they can do something
    // about, and it is the higher rung: turning full-page reminders on restores rung 3,
    // where turning the sound on would only restore rung 2 (D-115). Both sentences are
    // actionable now, which is precisely the case D-098's reasoning could not decide and
    // D-115's can.
    const r = await rig({ ok: true }, DAY15_CHANNELS, false);
    await driftToLevelThree(r);
    const codes = r.snapshot()?.notices.map((n) => n.code) ?? [];
    expect(codes, "the actionable gap, named at session start before any check-in").toContain("overlay_disabled");
    // And that is the **only** thing this user is told about their ladder (D-101). The
    // clamp from rung 2 to rung 1 is missing the sound alone, so `sound_disabled` would be
    // true as well — and two sentences about one ladder is what D-094 settled against.
    expect(codes.filter((c) => c === "overlay_disabled")).toHaveLength(1);
    expect(codes, "one ladder, one sentence").not.toContain("sound_disabled");
  });

  it("a set missing both, with the overlay ON, says only what is still true", async () => {
    // The overlay preference is on, so "turned off" would be false for it. The overlay's
    // real cause — permission or page — is not knowable before a `show()`, and the sound's
    // sentence, whose preference *is* off, is the one that remains.
    const r = await rig({ ok: true }, DAY15_CHANNELS, true);
    await driftToLevelThree(r);
    const codes = r.snapshot()?.notices.map((n) => n.code) ?? [];
    expect(codes, "the preference is on: this sentence would be a lie").not.toContain("overlay_disabled");
    expect(codes.filter((c) => c === "sound_disabled")).toHaveLength(1);
    expect(codes).not.toContain("overlay_permission_missing");
    expect(codes).not.toContain("overlay_unavailable_page");
  });

  it("a set missing only the sound, overlay ON, reaches rung 3 and names the sound", async () => {
    // The overlay is in the set, so no rung is missing it and the overlay branch cannot
    // fire whatever the preference says. The level-2 clamp still earns the sound's notice.
    const r = await rig({ ok: true }, DAY16_CHANNELS, true);
    await driftToLevelThree(r);
    const codes = r.snapshot()?.notices.map((n) => n.code) ?? [];
    expect(codes).not.toContain("overlay_disabled");
    expect(codes.filter((c) => c === "sound_disabled")).toHaveLength(1);
    expect(r.overlay.shown, "rung 3 was deliverable, so it was delivered").toHaveLength(1);
    expect((await r.records()).map((x) => x.level)).toEqual([1, 1, 3]);
  });

  it("a set missing only the sound, overlay OFF, still names only the sound", async () => {
    // A combination no live build reaches — `deliverableChannels()` only adds `overlay`
    // when `enabled` is true — but the engine takes the set and the boolean as two separate
    // facts, so it is pinned: the branch is about a **missing** overlay, and nothing is
    // missing one here. The preference alone must never raise the notice.
    const r = await rig({ ok: true }, DAY16_CHANNELS, false);
    await driftToLevelThree(r);
    const codes = r.snapshot()?.notices.map((n) => n.code) ?? [];
    expect(codes, "the channel is present: there is no gap to name").not.toContain("overlay_disabled");
    expect(codes.filter((c) => c === "sound_disabled")).toHaveLength(1);
  });
});

/**
 * H2: the navigation race, and the outcome it has to leave behind.
 *
 * A navigation between the two injection calls fails call 2 — `inject.ts` targets
 * `documentIds`, so there is nothing to configure — and the adapter reads that as
 * `dismissed` and forgets the nonce. OVERLAY_SPEC §8.5 and API_CONTRACTS §4 item 8 both say
 * the intervention **becomes `dismissed`**; nothing wrote it, and `tabs.onUpdated` →
 * `overlayTabGone` caught the same navigation only inside a narrow window, so the recorded
 * outcome was nondeterministic — worse than either answer consistently.
 */
describe("H2 the navigation race records its outcome", () => {
  /** The record for the level-3 check-in, once every queued job has run. */
  async function levelThree(r: Rig): Promise<InterventionRecord | undefined> {
    // Two drains: the dismissal is queued by a `.then` on the confirm, so the first drain
    // can be ahead of it in the queue.
    await r.drain();
    await r.drain();
    return (await r.records())[2];
  }

  it("records the dismissal the spec promises", async () => {
    const r = await rig({ ok: false, refusal: "dismissed" }, DAY16_CHANNELS, true);
    await driftToLevelThree(r);
    const record = await levelThree(r);
    expect(record?.level, "the policy decided rung 3; what the page did is a separate fact").toBe(3);
    expect(record?.response, "the page left between the two calls: that IS a dismissal").toBe("dismissed");
    expect(record?.respondedAt).toBe(r.h.clock.now());
    // It is still a delivered check-in: the notification carried it and the cap is spent.
    expect(record?.deliveredVia).toEqual(["badge", "panel", "notification"]);
  });

  it("records it exactly once, even when overlayTabGone fires for the same navigation", async () => {
    // The two paths are the effect runner's (above) and `sw.ts`'s tab listener, which calls
    // the same `recordDismissal` through `overlayResponses.dismiss`. Whichever is second
    // finds a record that already carries a response and writes nothing — the D-079 guard,
    // in the single place that holds it. Remove that guard and this test fails: the count
    // goes up and `respondedAt` moves to the second write's instant.
    const r = await rig({ ok: false, refusal: "dismissed" }, DAY16_CHANNELS, true);
    await driftToLevelThree(r);
    const first = await levelThree(r);
    expect(first?.response).toBe("dismissed");
    const writesSoFar = r.puts();
    r.h.clock.advance(MIN);
    // `overlayTabGone`'s path, exactly as `sw.ts` wires it: the shared guarded write.
    await r.engine.run((repos) => recordDismissal(repos, first?.id ?? "", r.h.clock.now()));
    expect(r.puts(), "a second dismissal for the same intervention writes nothing").toBe(writesSoFar);
    const again = (await r.records())[2];
    expect(again?.respondedAt, "the first answer is the answer, and it did not move").toBe(first?.respondedAt);
  });

  it("records NO dismissal for the four refusals the user dismissed nothing in", async () => {
    // `permission_missing`, `unavailable_page`, `not_hardened` and `failed` all mean the
    // channel was not there. Writing `dismissed` for them would put a response on a record
    // the user never answered — and would then block the answer they can still give on the
    // notification, which is on screen and live.
    for (const refusal of ["permission_missing", "unavailable_page", "not_hardened", "failed"] as const) {
      const r = await rig({ ok: false, refusal }, DAY16_CHANNELS, true);
      await driftToLevelThree(r);
      const record = await levelThree(r);
      expect(record?.level, refusal).toBe(3);
      expect(record?.response, refusal).toBeUndefined();
      expect(record?.respondedAt, refusal).toBeUndefined();
    }
  });

  it("leaves an overlay that really ran unanswered, for the user to answer", async () => {
    const r = await rig({ ok: true }, DAY16_CHANNELS, true);
    await driftToLevelThree(r);
    const record = await levelThree(r);
    expect(record?.deliveredVia).toContain("overlay");
    expect(record?.response, "it is up in front of them: nothing has been answered yet").toBeUndefined();
  });
});

/**
 * **D-104 / AC-1: the overlay survives its own delivery.**
 *
 * The test that would have caught the Day 16 S1, written at the level the defect lived at:
 * the real engine, the real lifecycle, and the two wires `sw.ts` puts between them — the
 * `overlay` port arms the TTL when a show succeeds, and `onState` reconciles the overlay
 * against every published state. Nothing else is needed to reproduce it. `ShowOverlay`
 * queues a `confirm` carrying its own delivery outcome, `confirm` does
 * `delete settled.pending`, that state is published, and the old `removeStale` guard —
 * "keep it only while `pending.level === 3`" — tore the overlay off the page on the very
 * next tick. In a browser that was 6–21 ms after it appeared.
 *
 * `lifecycle.test.ts` pins the guard itself; this pins the wiring, which is where the
 * defect was actually reachable.
 */
describe("D-104 the overlay survives the confirm its own delivery queues", () => {
  /** `sw.ts`'s two wires, and nothing else: the arm on show, and `onState` → `removeStale`. */
  async function wired(): Promise<{
    life: OverlayLifecycle;
    engine: ReturnType<typeof engineFor>;
    shown: string[];
    removals: () => number;
    settled: () => Promise<void>;
    drift: () => Promise<void>;
    h: Harness;
  }> {
    const h = await harness();
    let record: { interventionId: string; tabId: number; expiresAt: number } | null = null;
    let removals = 0;
    const life = createOverlayLifecycle({
      alarms: { create: () => Promise.resolve(), clear: () => Promise.resolve() },
      overlay: {
        pending: () => Promise.resolve(record),
        remove: () => {
          removals += 1;
          const taken = record;
          record = null;
          return Promise.resolve(taken);
        },
      },
      now: () => h.clock.now(),
      dismiss: () => Promise.resolve(),
    });
    const shown: string[] = [];
    const overlay: FakeOverlay = {
      answer: { ok: true },
      shown: [],
      // Exactly `sw.ts`'s `overlay.show`: the adapter writes the nonce record, then the
      // lifecycle arms the TTL from that record's own instant.
      show: async (request) => {
        shown.push(request.interventionId);
        record = { interventionId: request.interventionId, tabId: request.tabId, expiresAt: h.clock.now() + 120_000 };
        await life.armTtl(request.interventionId);
        return { ok: true };
      },
    };
    const ports = fakePorts([], overlay);
    // `onState` is `void`ed in `sw.ts`; chained here so a test can await the reconciliation
    // instead of racing it, which is the same ordering with the microtask made explicit.
    let chain = Promise.resolve();
    const engine = engineFor(h, ports, {
      deliverableChannels: () => DAY16_CHANNELS,
      onState: (state) => {
        chain = chain.then(() => life.removeStale(state));
      },
    });
    const reply = await engine.enqueue(
      command("session.start", { draft: { ...startDraft.draft, mode: "strict", nextStep: "Outline section 2" } }),
    );
    expect(reply.ok).toBe(true);
    const sessionId = sessionIdOf(reply);
    const r: Rig = {
      h,
      ports,
      overlay,
      engine,
      sessionId,
      records: () => h.repos.interventions?.listForSession(sessionId) ?? Promise.resolve([]),
      snapshot: () => ports.snapshot.published.at(-1),
      drain: () => engine.run(() => Promise.resolve(undefined)),
      puts: () => 0,
    };
    return {
      life,
      engine,
      shown,
      h,
      removals: () => removals,
      settled: async () => {
        await r.drain();
        await chain;
      },
      drift: () => driftToLevelThree(r),
    };
  }

  it("is still on the page after its intervention's delivery is confirmed", async () => {
    const w = await wired();
    await w.drift();
    await w.settled();
    expect(w.shown, "rung 3 delivered an overlay").toHaveLength(1);
    expect(
      w.life.showingFor(),
      "the confirm that settled `pending` is the delivery being confirmed, not the user answering",
    ).toBe(w.shown[0]);
    expect(w.removals(), "nothing may take it off the page before the user has had it").toBe(0);
  });

  it("stays up through every later input of an ACTIVE session", async () => {
    // A state is published for every input, so surviving one is not enough: an idle signal,
    // a tick and an observation all reconcile the overlay again.
    const w = await wired();
    await w.drift();
    await w.settled();
    for (let i = 0; i < 3; i += 1) {
      w.h.clock.advance(10 * SEC);
      expect((await w.engine.enqueue({ kind: "tick" })).ok).toBe(true);
      await w.settled();
    }
    expect(w.removals()).toBe(0);
    expect(w.life.showingFor()).toBe(w.shown[0]);
  });

  it("and comes down the moment the session stops being ACTIVE", async () => {
    // AC-2 through the real engine: the user pauses, so the overlay is answering for a
    // session that is not running.
    const w = await wired();
    await w.drift();
    await w.settled();
    expect(w.removals()).toBe(0);
    expect((await w.engine.enqueue(command("session.pause", {}))).ok).toBe(true);
    await w.settled();
    expect(w.removals(), "a paused session has no business holding a page hostage").toBe(1);
    expect(w.life.showingFor()).toBeNull();
  });
});

/**
 * **D-105 / B-022: an *undetermined* channel is not a *missing* one.**
 *
 * `deliverableChannels()` in `sw.ts` can only add `"overlay"` when it has an observation to
 * ask about — the host permission, the exclusion class and whether a page can host a script
 * at all are all facts about an observed page. The observation pipeline is gated on an
 * ACTIVE session, so at `session.start` there is never an observation, and the overlay was
 * therefore reported as *not deliverable* for every Strict session whatever the user's
 * preference. The sentence the user sees today is still true — this build has no sound and
 * that rung 2 really will arrive without one — but the internal fact behind it was false,
 * and on Day 17 the same race produces a diag code for a ladder that is not actually capped.
 *
 * So the cause is fixed and the sentence is left alone. The three cases a user can be in
 * today are pinned here as "unchanged", because two e2e suites assert them.
 */
describe("D-105 a channel whose availability is not yet determined", () => {
  const UNDETERMINED_OVERLAY: DeliverableChannels = new Set(["overlay"] as const);
  const WITH_SOUND: DeliverableChannels = new Set(["badge", "panel", "notification", "sound"] as const);

  /** A session at its first input: started, with no observation and so no overlay answer. */
  async function atStart(options: {
    mode: string;
    channels: DeliverableChannels;
    overlayEnabled: boolean;
    /** D-114: `prefs.sound.enabled`; defaults to off, for the reason `rig` gives. */
    soundEnabled?: boolean;
    /** Day 16's bug: nothing is undetermined, so the absent overlay reads as a real gap. */
    undetermined?: DeliverableChannels;
  }): Promise<{ codes: string[]; diag: string[] }> {
    const h = await harness();
    {
      const current = (await h.repos.prefs.get()).prefs;
      await h.repos.prefs.put({
        ...current,
        overlay: { ...current.overlay, enabled: options.overlayEnabled },
        sound: { ...current.sound, enabled: options.soundEnabled ?? false },
      });
    }
    const ports = fakePorts([], fakeOverlay());
    const unknown = options.undetermined;
    const engine = engineFor(h, ports, {
      deliverableChannels: () => options.channels,
      ...(unknown !== undefined && { undeterminedChannels: () => unknown }),
    });
    const reply = await engine.enqueue(
      command("session.start", { draft: { ...startDraft.draft, mode: options.mode, nextStep: "Outline section 2" } }),
    );
    expect(reply.ok).toBe(true);
    await engine.run(() => Promise.resolve(undefined));
    return {
      codes: ports.snapshot.published.at(-1)?.notices.map((n) => n.code) ?? [],
      diag: (await h.repos.diag.list()).map((d) => d.code),
    };
  }

  it("Strict with the overlay ON still sees exactly the sentence it sees today", async () => {
    // **The acceptance for this half.** The gap that is real at session start is the sound,
    // which this user has switched off; the overlay is simply not yet asked about. The
    // *shape* does not move — one sentence, about the sound — but the code did, from
    // `alert_channel_unavailable` to `sound_disabled` (D-114). Two e2e suites assert the old
    // code and are D-116's to change, not this file's.
    const r = await atStart({
      mode: "strict",
      channels: DAY15_CHANNELS,
      overlayEnabled: true,
      undetermined: UNDETERMINED_OVERLAY,
    });
    expect(r.codes).toContain("sound_disabled");
    expect(r.codes, "the user has not turned it off, so that sentence stays false").not.toContain("overlay_disabled");
  });

  it("Strict with the overlay OFF still says it is turned off", async () => {
    // A preference is knowable with no page at all, so an overlay switched off is a
    // *determined* absence and stays in the gap. `sw.ts` puts nothing in the undetermined
    // set in this case; the empty set here is that wiring, stated.
    const r = await atStart({
      mode: "strict",
      channels: DAY15_CHANNELS,
      overlayEnabled: false,
      undetermined: new Set(),
    });
    expect(r.codes, "the one sentence this user can act on").toContain("overlay_disabled");
  });

  it("Gentle is untouched, and gets no ladder sentence at all", async () => {
    // **Reported rather than adjusted.** The brief for this change says Gentle "still shows
    // the sound's sentence" at session start. It does not, and did not before this
    // change either: `decidedLevel` returns 1 for every non-Strict mode, level 1's rung is
    // the notification, and this build delivers notifications — so `ladderRungs("gentle")`
    // is `[1]`, nothing is missing from it, and the session-start block never runs whatever
    // the preferences say (D-117, D-119). `alerts.test.ts` has asserted
    // the same thing since Day 15 ("a Gentle session is not told anything of the sort").
    // What matters for this change is that Gentle is unaffected by it, which is what is
    // pinned here: the same notices with the undetermined set and without it.
    const withUndetermined = await atStart({
      mode: "gentle",
      channels: DAY15_CHANNELS,
      overlayEnabled: true,
      undetermined: UNDETERMINED_OVERLAY,
    });
    const asBefore = await atStart({ mode: "gentle", channels: DAY15_CHANNELS, overlayEnabled: true });
    expect(withUndetermined.codes).toEqual(asBefore.codes);
    expect(withUndetermined.codes).not.toContain("sound_disabled");
    expect(withUndetermined.codes).not.toContain("overlay_disabled");
  });

  it("Day 17's shape: no ladder notice AND no diag code for a ladder that is not capped", async () => {
    // The reason this matters beyond today. With a real sound in the set, the only thing the
    // session-start check could still call missing is the overlay — and at session start it
    // has not been asked about. Day 16's code pushed `E_OVERLAY_CHANNEL_ABSENT` here: a
    // recorded claim that the channel was absent, for a build in which it is present and
    // will be delivered as soon as the first observation lands.
    const r = await atStart({
      mode: "strict",
      channels: WITH_SOUND,
      soundEnabled: true,
      overlayEnabled: true,
      undetermined: UNDETERMINED_OVERLAY,
    });
    expect(r.codes, "nothing true to say: one channel is present and the other is unasked").toEqual(
      r.codes.filter((c) => c !== "overlay_disabled" && c !== "sound_disabled"),
    );
    expect(r.diag, "and no trace of a gap that has not been established").not.toContain("E_OVERLAY_CHANNEL_ABSENT");
    // Day 17 made the fixture honest as well as passing. Written on Day 16, this test's
    // "build with the sound" was a set no code could produce and a preference nothing read;
    // now the sound is real, `soundEnabled: true` is the default preference, and the set is
    // one `deliverableChannels()` actually returns. The three shapes this case belongs to
    // are asserted together in `tests/unit/engine/sound-effect.test.ts` (D-115).
  });

  it("but a channel that really is absent still leaves its trace", async () => {
    // The control for the test above, and the reason the fix is a subtraction of the
    // *undetermined* set rather than of the overlay. Same build, same preference, with the
    // overlay's availability determined — a page has been observed and the answer was no.
    // That is a real gap, it is still not nameable in a sentence (the preference is on), and
    // the diag code is still the only trace it gets.
    const r = await atStart({
      mode: "strict",
      channels: WITH_SOUND,
      soundEnabled: true,
      overlayEnabled: true,
      undetermined: new Set(),
    });
    expect(r.diag).toContain("E_OVERLAY_CHANNEL_ABSENT");
  });

  it("defaults to Day 16's reading when a caller passes no undetermined set", async () => {
    // The option is optional, and its default is the conservative one: every absent channel
    // is a real gap. A build that forgot to wire it over-reports a gap rather than hiding
    // one, and every call site written before D-105 keeps the behaviour it was written for.
    const r = await atStart({ mode: "strict", channels: WITH_SOUND, soundEnabled: true, overlayEnabled: true });
    expect(r.diag).toContain("E_OVERLAY_CHANNEL_ABSENT");
  });
});
