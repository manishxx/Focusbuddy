/**
 * The overlay's lifetime, away from the page and away from the delivery (D-092, D-093,
 * OVERLAY_SPEC §2, API_CONTRACTS §4.8).
 *
 * `createOverlayAdapter` owns *how* an overlay is put on a page and taken off it. This
 * module owns *when*: the TTL that turns a stale overlay into a recorded `dismissed`, the
 * removal that follows the session's own state, and the single piece of memory — which
 * intervention the overlay is up for — that both of those need.
 *
 * It exists as its own file for one reason, stated plainly: all of this used to live at
 * the top level of `sw.ts`, which registers `chrome.*` listeners on import and therefore
 * cannot be loaded under vitest. A timer that writes `dismissed` into a user's record is
 * exactly the thing that fails quietly and is found weeks later in a summary that says
 * someone dismissed an intervention they never saw. Every dependency is injected so that
 * the timer can be driven, and wrongly driven, by a test.
 *
 * Nothing here touches Chrome, holds a host, a URL or a title, or knows what an overlay
 * looks like.
 */
import type { ActiveState } from "../../core/types";

/**
 * The alarm's name. It is deliberately **not** one of the reducer's `AlarmName`s: nothing
 * in core knows an overlay exists, and the worker intercepts this one before any input is
 * submitted, so the engine's alarm union stays closed.
 */
export const OVERLAY_TTL_ALARM = "fb.overlayTtl";

/**
 * M2: the alarm Chrome would not create.
 *
 * Creating it is best effort and stays best effort — a refused alarm must not cost the
 * overlay, which is up on someone's page and still has to be removable by state. But the
 * result of swallowing it is an overlay with **no TTL at all**, which is exactly the case
 * the TTL exists to close (T13: a thing that looks alive, whose every button is refused,
 * with nothing to say so). Every other best-effort swallow in this day's code leaves a
 * trace — `E_OVERLAY_PENDING_WRITE`, `E_CARRY_READ_FAILED`, `E_QUIET_WRITE_FAILED` — and
 * this one left none, so it could only ever have been found by someone re-reading the line.
 */
export const OVERLAY_TTL_ALARM_DIAG = "E_OVERLAY_TTL_ALARM";

/** The part of `AlarmsPort` this needs. */
export type LifecycleAlarms = {
  create(name: string, spec: { when: number }): Promise<void>;
  clear(name: string): Promise<void>;
};

/**
 * The part of `OverlayAdapter` this needs: where the nonce record is, and how to take the
 * overlay down. `remove()` returning the record it took is what makes "was this already
 * answered?" answerable — see `settleStale`.
 */
export type LifecycleOverlay = {
  pending(): Promise<{ interventionId: string; tabId: number; expiresAt: number } | null>;
  remove(): Promise<{ interventionId: string } | null>;
};

export type OverlayLifecycleDeps = {
  alarms: LifecycleAlarms;
  overlay: LifecycleOverlay;
  now: () => number;
  /** Records the intervention as `dismissed` (the ordinary response path, no special case). */
  dismiss: (interventionId: string) => Promise<void>;
  /** M2: where a swallowed failure goes. Absent means the trace is dropped, as before. */
  diag?: (code: string) => void;
};

export type OverlayLifecycle = {
  /** The overlay for `interventionId` went up; arm its TTL. */
  armTtl(interventionId: string): Promise<void>;
  /** The TTL alarm fired. */
  ttlElapsed(): Promise<void>;
  /** The session's state changed: take the overlay down once the session is no longer
   *  ACTIVE. D-104: this is the *third* of the three events that end an overlay, and the
   *  only one this method is still responsible for. */
  removeStale(state: ActiveState | null): Promise<void>;
  /**
   * D-104: the intervention was answered somewhere **else** — the side panel, the
   * intervention page, a notification button — so the overlay standing on the page is
   * answering a question that has already been answered. Takes it down and forgets it, and
   * **records nothing**: the answer is already on the record, written by the path that took
   * it. A no-op unless the overlay is up for exactly this intervention, so the overlay's
   * own answer (which consumes the nonce and calls `forget()`) cannot double-remove.
   */
  answered(interventionId: string): Promise<void>;
  /** The overlay is no longer up, for a reason this module did not cause (an answer, a
   *  navigation, a deletion). Memory only: nothing is closed and nothing is recorded. */
  forget(): void;
  /** Which intervention the overlay is up for, or null. For assertions and for `sw.ts`. */
  showingFor(): string | null;
};

export function createOverlayLifecycle(deps: OverlayLifecycleDeps): OverlayLifecycle {
  /** One drift gets one overlay, so this is the whole of this module's state. */
  let showing: string | null = null;

  /**
   * Arms the TTL. **Best effort, and now audible** (M2): a refused alarm costs the
   * self-dismissal, not the overlay, so nothing above this is failed — but the overlay is
   * then on a page with no TTL behind it, and that gets a diag code rather than nothing.
   * Both call sites go through here, the re-arm after an early fire included: an overlay
   * that loses its alarm on the second attempt is in the same position as one that never
   * had it.
   */
  const arm = async (expiresAt: number): Promise<void> => {
    await deps.alarms.create(OVERLAY_TTL_ALARM, { when: expiresAt }).catch(() => {
      deps.diag?.(OVERLAY_TTL_ALARM_DIAG);
    });
  };

  /**
   * Takes the overlay down and records `dismissed` — **only if it was still unanswered.**
   *
   * `remove()` returns the pending record it took, or `null` when there was none to take.
   * A user who pressed a button has already had their nonce consumed by `takeResponse`,
   * which removes the record, so `null` here means "answered, or already gone" and this
   * writes nothing. That is the guard that stops a timer from overwriting an answer the
   * user really gave, and it is the adapter's own single-use nonce doing the work rather
   * than a second notion of "has this settled" kept here to disagree with it.
   */
  const settleStale = async (): Promise<void> => {
    showing = null;
    const taken = await deps.overlay.remove();
    if (taken !== null) await deps.dismiss(taken.interventionId);
  };

  return {
    showingFor: () => showing,
    forget: () => {
      showing = null;
    },

    async armTtl(interventionId) {
      showing = interventionId;
      // `expiresAt` is read back from the record the adapter has just written, so the TTL
      // has exactly one home. A second copy of `OVERLAY_TTL_MS` here is how the two drift.
      const pending = await deps.overlay.pending().catch(() => null);
      if (pending === null) return;
      await arm(pending.expiresAt);
    },

    /**
     * D-092: at `expiresAt` the nonce stops being usable, so every button on the overlay
     * would be refused and the overlay would not say so — a user who walked away comes back
     * to a thing that looks alive and is not (T13). At that instant `dismissed` is simply
     * true: they really did walk away.
     *
     * It is not at `countdownSec`. The bank has carried `overlay.countdownDone` — "Ready
     * when you are." — since Day 04, which is the line shown *at* zero and could never
     * render if the overlay closed then; a five-second self-close would turn the most
     * intrusive thing this product does into a flash, for the people least able to read it
     * in five seconds.
     */
    async ttlElapsed() {
      const pending = await deps.overlay.pending();
      // Already answered, already removed, or a browser session that has since restarted:
      // `storage.session` did not survive it, and neither did the overlay.
      if (pending === null) {
        showing = null;
        return;
      }
      if (pending.expiresAt > deps.now()) {
        // Chrome fired early. **Re-arm rather than dismiss an overlay that is still
        // answerable**: the alarm's time is Chrome's to choose, and `expiresAt` is the
        // fact. Dismissing here would record someone as having walked away from an overlay
        // that was still in front of them.
        await arm(pending.expiresAt);
        return;
      }
      await settleStale();
    },

    /**
     * No overlay once the state says there should be none.
     *
     * Removal is reconciliation, not delivery, which is why it follows the state rather
     * than an effect: it has to happen when the intervention settles, when the session
     * pauses, breaks or ends, and when a worker wakes into a state whose `pending` is
     * already gone — none of which any reducer path emits an effect for.
     *
     * The alarm is cleared with the overlay. An alarm left armed over a removed overlay
     * would fire into an empty `storage.session`, which is harmless today only because
     * `ttlElapsed` finds no record; leaving a timer running for something that no longer
     * exists is how the harmless case becomes the other kind.
     */
    async removeStale(state) {
      // D-104 / ADR-0011, OVERLAY_SPEC §2.1: **ACTIVE, and nothing else.** `pending` used to be in this guard, and that
      // was the Day 16 S1: `pending` means "a delivery has been attempted", not "the user
      // has answered", and the `confirm` the `ShowOverlay` effect queues for its own
      // delivery does `delete settled.pending` (reducer.ts). Every state notification runs
      // this, so the overlay was torn off the page 6–21 ms after it was put there — before
      // any human could answer it. Levels 0–1 never showed this because a badge, a panel
      // line and an OS notification are fire-and-forget: nothing reconciles them against
      // state. The overlay is the first channel whose presence *is* reconciled, and the
      // thing to reconcile it against is the **answer**, not the delivery.
      //
      // So the overlay stays while a session is ACTIVE and this module still holds the
      // intervention it is showing. The answer ends it by consuming the nonce — the
      // overlay's own button through `forget()`, any other surface through `answered()` —
      // and the TTL ends it through `settleStale`. Which is three events and no more, and
      // none of them is a state notification about a settled `pending`.
      //
      // `showing` is this module's memory of the adapter's nonce record, deliberately
      // rather than a read of `storage.session` here: this runs on *every* published state,
      // and a reconciliation loop that re-reads a record on every input is the thing D-104
      // ruled out. The two cannot drift, because every path that clears the record also
      // comes through `forget`, `answered` or `settleStale`.
      if (state !== null && state.session.state === "ACTIVE") return;
      // Worker-restart case, unchanged: after a restart `showing` is null while an overlay
      // may still be on a page and `storage.session` may still hold its record. Nothing is
      // reconciled from here (there is nothing in memory to reconcile), and the persisted
      // `chrome.alarms` TTL is what settles it.
      if (showing === null) return;
      showing = null;
      await deps.alarms.clear(OVERLAY_TTL_ALARM).catch(() => undefined);
      await deps.overlay.remove();
    },

    /**
     * D-104's other half. With `pending` out of `removeStale`'s guard, an intervention
     * answered from another surface would otherwise leave the overlay standing until its
     * TTL — a live-looking page element asking a question the user has already answered.
     * `createResponder` is the one implementation every surface's response goes through,
     * so this hangs off that single chokepoint rather than off a loop.
     *
     * Nothing is recorded here, under any circumstance: `respond` has already written the
     * real answer, and `InterventionRecord` has room for one. The id check is what keeps
     * the overlay's own answer from removing twice — that path consumed the nonce and
     * called `forget()`, so `showing` is already null and this returns at the first line.
     */
    async answered(interventionId) {
      if (showing === null || showing !== interventionId) return;
      showing = null;
      await deps.alarms.clear(OVERLAY_TTL_ALARM).catch(() => undefined);
      await deps.overlay.remove();
    },
  };
}
