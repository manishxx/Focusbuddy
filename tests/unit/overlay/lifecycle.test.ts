/**
 * D-092: the overlay's TTL self-dismissal, and the state-driven removal beside it.
 *
 * This file exists because the behaviour it covers writes `dismissed` into a user's record
 * on a timer. That is the shape of defect that fails quietly and is found weeks later in a
 * summary saying someone dismissed an intervention they never saw, so every branch is
 * driven here — including the two that must *not* record anything.
 *
 * The module under test holds no Chrome and no clock: the alarm port, the adapter, `now`
 * and the dismissal are all injected, which is the whole reason the extraction happened.
 */
import { describe, expect, it } from "vitest";
import {
  createOverlayLifecycle,
  OVERLAY_TTL_ALARM,
  OVERLAY_TTL_ALARM_DIAG,
  type LifecycleOverlay,
  type OverlayLifecycle,
} from "../../../src/shell/adapters/overlayLifecycle";
import type { ActiveState } from "../../../src/core/types";
import { pending as pendingFixture, state } from "../policy/helpers";

const NOW = 1_800_000_000_000;
const TTL = 120_000;

type Fakes = {
  life: OverlayLifecycle;
  alarms: { created: { name: string; when: number }[]; cleared: string[]; fail: boolean };
  overlay: LifecycleOverlay & {
    record: { interventionId: string; tabId: number; expiresAt: number } | null;
    removals: number;
    /** `remove()` answers with whatever is there and then takes it, as the adapter does. */
  };
  dismissed: string[];
  clock: { now: number };
  diag: string[];
};

function fakes(record: Fakes["overlay"]["record"] = { interventionId: "iv1", tabId: 7, expiresAt: NOW + TTL }): Fakes {
  const alarms: Fakes["alarms"] = { created: [], cleared: [], fail: false };
  const dismissed: string[] = [];
  const diag: string[] = [];
  const clock = { now: NOW };
  const overlay: Fakes["overlay"] = {
    record,
    removals: 0,
    pending: () => Promise.resolve(overlay.record),
    remove: () => {
      overlay.removals += 1;
      const taken = overlay.record;
      overlay.record = null;
      return Promise.resolve(taken === null ? null : { interventionId: taken.interventionId });
    },
  };
  const life = createOverlayLifecycle({
    alarms: {
      create: (name, spec) => {
        if (alarms.fail) return Promise.reject(new Error("alarms are down"));
        alarms.created.push({ name, when: spec.when });
        return Promise.resolve();
      },
      clear: (name) => {
        if (alarms.fail) return Promise.reject(new Error("alarms are down"));
        alarms.cleared.push(name);
        return Promise.resolve();
      },
    },
    overlay,
    now: () => clock.now,
    dismiss: (id) => {
      dismissed.push(id);
      return Promise.resolve();
    },
    diag: (code) => diag.push(code),
  });
  return { life, alarms, overlay, dismissed, clock, diag };
}

/** A Strict session with a level-3 check-in in flight: the state an overlay belongs to. */
const withOverlay = (over: Partial<Parameters<typeof state>[0]> = {}): ActiveState =>
  state({ mode: "strict", pending: pendingFixture({ level: 3, interventionId: "iv1" }), ...over });

describe("arming the TTL", () => {
  it("arms the alarm at the record's own expiresAt, not at a second copy of the TTL", async () => {
    const f = fakes();
    await f.life.armTtl("iv1");
    expect(f.alarms.created).toEqual([{ name: OVERLAY_TTL_ALARM, when: NOW + TTL }]);
    expect(f.life.showingFor()).toBe("iv1");
  });

  it("arms nothing when the adapter wrote no record", async () => {
    // No nonce record means the response could not have been validated anyway; the adapter
    // has already refused in that case, and there is nothing for a timer to expire.
    const f = fakes(null);
    await f.life.armTtl("iv1");
    expect(f.alarms.created).toEqual([]);
  });

  it("remembers the intervention even when the alarm could not be created", async () => {
    // An alarm Chrome refused costs the self-dismissal, not the overlay: the thing is up,
    // and the state-driven removal must still be able to take it down.
    const f = fakes();
    f.alarms.fail = true;
    await f.life.armTtl("iv1");
    expect(f.life.showingFor()).toBe("iv1");
  });

  it("M2: and leaves a diag code, because an overlay with no TTL is the case the TTL closes", async () => {
    // The behaviour above is deliberate and stays. What it must not be is silent: a
    // swallowed `alarms.create` leaves the overlay with no self-dismissal at all, which is
    // precisely T13, and every other best-effort swallow in this day's code pushes a code.
    const f = fakes();
    f.alarms.fail = true;
    await f.life.armTtl("iv1");
    expect(f.diag).toEqual([OVERLAY_TTL_ALARM_DIAG]);
    expect(f.alarms.created, "and no alarm was created, which is the fact it records").toEqual([]);
  });

  it("records nothing when the alarm was created", async () => {
    const f = fakes();
    await f.life.armTtl("iv1");
    expect(f.diag).toEqual([]);
  });

  it("records the same code when the RE-arm after an early fire is refused", async () => {
    // Chrome fired early, so `ttlElapsed` puts the alarm back rather than dismissing an
    // overlay that is still answerable. If *that* is refused the overlay has lost its TTL
    // just as completely, so it is the same code from the same place.
    const f = fakes();
    await f.life.armTtl("iv1");
    f.clock.now = NOW + TTL - 1;
    f.alarms.fail = true;
    await f.life.ttlElapsed();
    expect(f.diag).toEqual([OVERLAY_TTL_ALARM_DIAG]);
    expect(f.dismissed, "and it still did not dismiss an overlay that is still up").toEqual([]);
  });
});

describe("the TTL elapsing", () => {
  it("dismisses an overlay whose nonce has expired", async () => {
    const f = fakes();
    await f.life.armTtl("iv1");
    f.clock.now = NOW + TTL;
    await f.life.ttlElapsed();
    expect(f.overlay.removals, "the overlay comes off the page").toBe(1);
    expect(f.dismissed, "and the outcome is recorded: they really did walk away").toEqual(["iv1"]);
    expect(f.life.showingFor()).toBeNull();
  });

  it("re-arms instead of dismissing when Chrome fires early", async () => {
    // The alarm's time is Chrome's to choose; `expiresAt` is the fact. Dismissing here
    // would record someone as having walked away from an overlay still in front of them.
    const f = fakes();
    await f.life.armTtl("iv1");
    f.clock.now = NOW + TTL - 1;
    await f.life.ttlElapsed();
    expect(f.dismissed, "nothing is recorded for an overlay that is still answerable").toEqual([]);
    expect(f.overlay.removals, "and nothing is taken off the page").toBe(0);
    expect(f.alarms.created, "the alarm is put back, at the same instant").toEqual([
      { name: OVERLAY_TTL_ALARM, when: NOW + TTL },
      { name: OVERLAY_TTL_ALARM, when: NOW + TTL },
    ]);
    // And when it does fire on time, it dismisses.
    f.clock.now = NOW + TTL;
    await f.life.ttlElapsed();
    expect(f.dismissed).toEqual(["iv1"]);
  });

  it("fires exactly at expiresAt, not a millisecond before", async () => {
    const f = fakes();
    await f.life.armTtl("iv1");
    f.clock.now = NOW + TTL;
    await f.life.ttlElapsed();
    expect(f.dismissed).toEqual(["iv1"]);
  });

  it("never overwrites an answer the user really gave", async () => {
    // **The assertion this module was extracted for.** A user who pressed a button has had
    // their nonce consumed by `takeResponse`, which removes the record — so `remove()`
    // answers `null` and there is nothing here to record. The single-use nonce is the
    // guard, rather than a second notion of "has this settled" kept here to disagree with it.
    const f = fakes();
    await f.life.armTtl("iv1");
    f.overlay.record = null; // the user answered; the adapter consumed the nonce
    f.clock.now = NOW + TTL;
    await f.life.ttlElapsed();
    expect(f.dismissed, "a timer must not turn an answered intervention into a dismissal").toEqual([]);
    expect(f.overlay.removals).toBe(0);
    expect(f.life.showingFor()).toBeNull();
  });

  it("never overwrites an answer that lands while the alarm is firing", async () => {
    // The sharper half of the same guard. The test above answers *before* the alarm fires,
    // which the `pending()` read catches. This one answers in the gap between that read and
    // the removal — a real race, because the button press and the alarm are two separate
    // trips through the worker — and the only thing that catches it is `remove()` answering
    // `null` for a record `takeResponse` has already consumed. Trusting this module's own
    // memory of which intervention was showing would write `dismissed` over their answer.
    const f = fakes();
    await f.life.armTtl("iv1");
    f.clock.now = NOW + TTL;
    f.overlay.remove = () => {
      // The user got their answer in first: `takeResponse` consumed the nonce and took the
      // record with it, so there is nothing left for `remove()` to hand back.
      f.overlay.record = null;
      f.overlay.removals += 1;
      return Promise.resolve(null);
    };
    await f.life.ttlElapsed();
    expect(f.dismissed, "a timer must not turn an answered intervention into a dismissal").toEqual([]);
    expect(f.life.showingFor()).toBeNull();
  });

  it("records nothing after a browser restart", async () => {
    // `storage.session` did not survive it, and neither did the overlay. The alarm may
    // still fire; it finds no record and writes nothing.
    const f = fakes(null);
    f.clock.now = NOW + TTL;
    await f.life.ttlElapsed();
    expect(f.dismissed).toEqual([]);
    expect(f.overlay.removals).toBe(0);
  });

  it("dismisses once, however many times the alarm fires", async () => {
    const f = fakes();
    await f.life.armTtl("iv1");
    f.clock.now = NOW + TTL;
    await f.life.ttlElapsed();
    await f.life.ttlElapsed();
    await f.life.ttlElapsed();
    expect(f.dismissed, "the record is taken once, so the outcome is written once").toEqual(["iv1"]);
  });
});

describe("removal follows the state", () => {
  it("keeps the overlay while a level-3 check-in is in flight on an ACTIVE session", async () => {
    const f = fakes();
    await f.life.armTtl("iv1");
    await f.life.removeStale(withOverlay());
    expect(f.overlay.removals).toBe(0);
    expect(f.alarms.cleared).toEqual([]);
    expect(f.life.showingFor()).toBe("iv1");
  });

  /**
   * **AC-1 / D-104: the assertion this file had inverted.**
   *
   * This case used to live in the `gone` table below, as "the intervention settled" →
   * `removals === 1`, and it ratified the Day 16 S1. The state it builds is the state that
   * exists one tick after the overlay is put on the page: `ShowOverlay` queues a `confirm`
   * for its own delivery, `confirm` does `delete settled.pending` (reducer.ts), and that
   * settled state is published like every other. Removing the overlay on it meant the
   * overlay was torn off 6–21 ms after it appeared, measured in a real browser — no user
   * could ever answer it, and AC-05's three assertions were unreachable on the product path.
   *
   * `pending` means **a delivery has been attempted**, not **the user has answered**. The
   * overlay's presence is reconciled against the answer, so a settled `pending` on an ACTIVE
   * session leaves it exactly where it is.
   */
  it("AC-1: survives the confirm that `ShowOverlay` itself queues — delivery is not an answer", async () => {
    const f = fakes();
    await f.life.armTtl("iv1");
    // `confirm` has settled the intervention: `pending` is gone, the session is still
    // ACTIVE, and the overlay is on the page with a live nonce.
    await f.life.removeStale(state({ mode: "strict" }));
    expect(f.overlay.removals, "the overlay the product just delivered must still be there").toBe(0);
    expect(f.life.showingFor()).toBe("iv1");
    expect(f.alarms.cleared, "and its TTL is still armed, because it is still answerable").toEqual([]);
    expect(f.dismissed, "and nothing has been recorded about it").toEqual([]);
    // Every later input publishes state too, so it has to keep surviving them.
    await f.life.removeStale(state({ mode: "strict" }));
    await f.life.removeStale(state({ mode: "strict" }));
    expect(f.overlay.removals).toBe(0);
  });

  it("stays up for a check-in of a level the overlay does not belong to", async () => {
    // The same correction, one step further on. This was the `gone` table's last row. A
    // level-1 check-in decided *after* this overlay went up says nothing about this
    // overlay: its nonce is still live, its buttons still work, and D-104's three events
    // are the only things that end it. Removing it here would be the S1 again, reached by
    // the next episode rather than by its own `confirm`.
    const f = fakes();
    await f.life.armTtl("iv1");
    await f.life.removeStale(state({ mode: "strict", pending: pendingFixture({ level: 1 }) }));
    expect(f.overlay.removals).toBe(0);
    expect(f.life.showingFor()).toBe("iv1");
  });

  /** AC-2: the one thing that is still `removeStale`'s job — the session stops being ACTIVE. */
  const gone: { name: string; build: () => ActiveState | null }[] = [
    { name: "the session is paused", build: () => withOverlay({ sessionState: "PAUSED" }) },
    { name: "the session is on a break", build: () => withOverlay({ sessionState: "ON_BREAK" }) },
    {
      // `ending` is only ever set together with `state: "ENDING"` (reducer `endNow`), so
      // this is the real shape of a session winding down rather than an invented one.
      name: "the session is ending",
      build: () => withOverlay({ sessionState: "ENDING", ending: { endReason: "user_stop", endedAt: NOW } }),
    },
    { name: "there is no session at all", build: () => null },
    {
      // Not ACTIVE, and with no `pending` either: both of the facts that used to be in the
      // guard are absent, and it is the session's state alone that takes the overlay down.
      name: "the session ended and its intervention settled",
      build: () => state({ mode: "strict", sessionState: "ENDING", ending: { endReason: "user_stop", endedAt: NOW } }),
    },
  ];

  for (const { name, build } of gone) {
    it(`takes the overlay down and clears the alarm when ${name}`, async () => {
      const f = fakes();
      await f.life.armTtl("iv1");
      await f.life.removeStale(build());
      expect(f.overlay.removals, name).toBe(1);
      expect(f.alarms.cleared, "a timer left running for something that no longer exists").toEqual([OVERLAY_TTL_ALARM]);
      expect(f.life.showingFor()).toBeNull();
    });
  }

  it("records no dismissal: a removal the state asked for is not a response", async () => {
    // The session ended, or the intervention settled. Whatever happened to it has already
    // been recorded by the path that caused it; writing `dismissed` here would invent a
    // second outcome for the same intervention.
    const f = fakes();
    await f.life.armTtl("iv1");
    await f.life.removeStale(null);
    expect(f.dismissed).toEqual([]);
  });

  it("does nothing at all when no overlay is up", async () => {
    // Every input publishes state, so this runs constantly. It must not ask Chrome to
    // clear an alarm or close an overlay on every tick of a session that has neither.
    const f = fakes();
    await f.life.removeStale(null);
    await f.life.removeStale(state({ mode: "gentle" }));
    expect(f.alarms.cleared).toEqual([]);
    expect(f.overlay.removals).toBe(0);
  });

  it("still takes the overlay down when the alarm cannot be cleared", async () => {
    // Clearing is best effort; the overlay coming off the page is not.
    const f = fakes();
    await f.life.armTtl("iv1");
    f.alarms.fail = true;
    await f.life.removeStale(null);
    expect(f.overlay.removals).toBe(1);
  });
});

describe("forget", () => {
  it("clears the memory without closing or recording anything", async () => {
    // The user answered, the tab navigated, or all data was deleted: the overlay is going
    // or gone by another hand, and this module must not add an outcome of its own.
    const f = fakes();
    await f.life.armTtl("iv1");
    f.life.forget();
    expect(f.life.showingFor()).toBeNull();
    expect(f.overlay.removals).toBe(0);
    expect(f.dismissed).toEqual([]);
    // And a later state change finds nothing to do, so no second removal is attempted.
    await f.life.removeStale(null);
    expect(f.overlay.removals).toBe(0);
  });
});

describe("answered somewhere else (D-104, AC-3 / AC-4)", () => {
  it("AC-3: takes the overlay down, clears the alarm, and records nothing", async () => {
    // The hole the S1 fix opens and has to close in the same change. With `pending` out of
    // `removeStale`'s guard, an intervention answered in the side panel, on the
    // intervention page or on a notification button would leave the overlay standing on the
    // page until its TTL — a live-looking question that has already been answered. Every
    // one of those surfaces goes through `createResponder`, which calls this.
    const f = fakes();
    await f.life.armTtl("iv1");
    await f.life.answered("iv1");
    expect(f.overlay.removals, "the question comes off the page").toBe(1);
    expect(f.alarms.cleared, "and its timer goes with it").toEqual([OVERLAY_TTL_ALARM]);
    expect(f.life.showingFor()).toBeNull();
    expect(
      f.dismissed,
      "nothing is recorded: the answer is already on the record, written by the path that took it",
    ).toEqual([]);
  });

  it("AC-4: leaves a showing overlay alone when a different intervention is answered", async () => {
    // A notification from an earlier check-in, answered late, must not take down the
    // overlay for the one in front of the user.
    const f = fakes();
    await f.life.armTtl("iv1");
    await f.life.answered("iv-other");
    expect(f.overlay.removals).toBe(0);
    expect(f.alarms.cleared).toEqual([]);
    expect(f.life.showingFor()).toBe("iv1");
    expect(f.dismissed).toEqual([]);
  });

  it("is a no-op when no overlay is up, so the overlay's own answer cannot remove twice", async () => {
    // The overlay's own button consumes the nonce and calls `forget()` before `respond` runs
    // (sw.ts, router.overlay.respond), so by the time this arrives there is nothing to show
    // for and nothing to close. Every response also reaches it for interventions that never
    // had an overlay at all, which is the same no-op.
    const f = fakes();
    await f.life.armTtl("iv1");
    f.life.forget();
    await f.life.answered("iv1");
    expect(f.overlay.removals, "the adapter already consumed the record; a second remove is a second close").toBe(0);
    expect(f.alarms.cleared).toEqual([]);
    expect(f.dismissed).toEqual([]);
    // And with nothing ever shown.
    const g = fakes();
    await g.life.answered("iv1");
    expect(g.overlay.removals).toBe(0);
  });

  it("the TTL has nothing left to settle once an answer elsewhere took the overlay", async () => {
    // AC-5's other half, from this side: `answered` removes the record as well as the
    // overlay, so a late alarm finds nothing and writes no dismissal over a real answer.
    const f = fakes();
    await f.life.armTtl("iv1");
    await f.life.answered("iv1");
    f.clock.now = NOW + TTL;
    await f.life.ttlElapsed();
    expect(f.dismissed).toEqual([]);
  });
});
