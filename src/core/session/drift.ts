/**
 * Drift evaluator (DRIFT_SPEC §2, §3; ARCHITECTURE §5.4; FR-C6, AC-23).
 *
 * Pure: no clock, no chrome, no storage. One function, `evaluateDrift`, is reached
 * from **every** evaluation path in the reducer — observation, attention change,
 * tick, pause, break, resume, end — so the tick path and the observation path cannot
 * reach different states for the same elapsed time (DRIFT_SPEC §3, last paragraph).
 *
 * **Settle before you decide.** Each evaluation first charges the interval since
 * `drift.since` to the accumulator *if the context it is leaving counted*, then
 * applies the context it is entering. The leaving context is `current.class` +
 * `current.reason` + `attention`, all of which are already on the state; nothing here
 * re-derives them from anything else.
 *
 * `accumulatedMs` means "time toward the current phase's threshold" (D-044):
 * LIKELY_IRRELEVANT time in DRIFT_PENDING, RELEVANT time in RECOVERING. It is
 * meaningless in ON_TASK (held at 0) and in DRIFTED (held at the crossing value).
 *
 * This module decides nothing about interventions: Day 12 produces phases, episodes
 * and one recovery event and fires nothing (DRIFT_SPEC §1.1).
 */
import type { ActiveState, Attention, ReasonCode, RelevanceClass } from "../types";

export type DriftState = ActiveState["drift"];

/** The thresholds, in milliseconds, from `prefs.driftThresholdSec` / `recoveryThresholdSec`. */
export type DriftThresholds = { driftMs: number; recoveryMs: number };

/**
 * A browsing context as the accumulator sees it. `undefined` is "no open context at
 * all" (DRIFT_SPEC §2, last row), which pauses it.
 */
export type DriftContext = { class: RelevanceClass; reason: ReasonCode; attention: Attention } | undefined;

/** What one context does to the accumulator (DRIFT_SPEC §2, the counting table). */
export type ContextKind = "irrelevant" | "relevant" | "paused";

export type DriftResult = {
  drift: DriftState;
  /** Episodes opened by this evaluation (0 or 1): the `driftEpisodes` increment. */
  opened: number;
  /** True when RECOVERING → ON_TASK completed: the `recoveries` increment. */
  recovered: boolean;
  /** The episode the recovery closed; always set when `recovered` is true. */
  episodeId?: string;
};

export const onTaskDrift = (at: number): DriftState => ({ phase: "ON_TASK", since: at, accumulatedMs: 0 });

/**
 * DRIFT_SPEC §2:
 * - LIKELY_IRRELEVANT under ACTIVE_INPUT counts toward drift;
 * - RELEVANT under ACTIVE_INPUT resets drift and counts toward recovery;
 * - UNCERTAIN, EXCLUDED and a placeholder title pause it (D-004: UNCERTAIN never
 *   starts drift either, which is the entry rule below);
 * - any class with attention other than ACTIVE_INPUT pauses it (D-006: absence is
 *   never distraction), and that **includes the recovery timer** (D-044): crediting
 *   an absence as recovery would announce a recovery to an empty chair.
 *
 * `reason === "placeholder"` is checked on its own, not through the class it
 * produces, so the rule survives any later change to what a placeholder classifies as.
 */
export function contextKind(context: DriftContext): ContextKind {
  if (context === undefined) return "paused";
  if (context.attention !== "ACTIVE_INPUT") return "paused";
  if (context.reason === "placeholder") return "paused";
  if (context.class === "LIKELY_IRRELEVANT") return "irrelevant";
  if (context.class === "RELEVANT") return "relevant";
  return "paused";
}

const result = (drift: DriftState, over: Partial<Omit<DriftResult, "drift">> = {}): DriftResult => ({
  drift,
  opened: 0,
  recovered: false,
  ...over,
});

/** DRIFT_PENDING → DRIFTED once the accumulator reaches the threshold: opens an episode. */
function crossed(drift: DriftState, t: DriftThresholds, newId: () => string): DriftResult {
  if (drift.accumulatedMs < t.driftMs) return result(drift);
  return result({ ...drift, phase: "DRIFTED", episodeId: newId() }, { opened: 1 });
}

/**
 * Step 1: charge the interval that is ending to the accumulator, by the rules of the
 * context being left, and move `since` to this evaluation's time. `since` moves even
 * when the interval is paused — the paused interval is not owed to any later
 * evaluation.
 */
function settle(drift: DriftState, leaving: DriftContext, at: number, t: DriftThresholds, newId: () => string) {
  const elapsed = Math.max(0, at - drift.since);
  const since = Math.max(drift.since, at);
  const kind = contextKind(leaving);
  switch (drift.phase) {
    case "ON_TASK":
      // Only reachable from a record written before this evaluator existed (a Day 11
      // `ActiveState` holds phase ON_TASK whatever its open context is). Charging the
      // interval here, rather than waiting for the next context change, is what stops
      // such a session from never drifting at all.
      if (kind === "irrelevant") {
        return crossed({ phase: "DRIFT_PENDING", since, accumulatedMs: elapsed }, t, newId);
      }
      return result({ ...drift, since, accumulatedMs: 0 });
    case "DRIFT_PENDING":
      if (kind === "relevant") return result(onTaskDrift(since));
      if (kind === "paused") return result({ ...drift, since });
      return crossed({ ...drift, since, accumulatedMs: drift.accumulatedMs + elapsed }, t, newId);
    case "DRIFTED":
      // The accumulator is held at its crossing value; only a RELEVANT context moves
      // the phase on, and that is the entry rule below.
      return result({ ...drift, since });
    default: {
      // RECOVERING
      if (kind === "irrelevant") return result(backToDrifted(drift, since, t));
      if (kind === "paused") return result({ ...drift, since });
      const accumulatedMs = drift.accumulatedMs + elapsed;
      if (accumulatedMs < t.recoveryMs) return result({ ...drift, since, accumulatedMs });
      // RECOVERING → ON_TASK: the episode closes, `recoveries` increments and the
      // recovery event is emitted by the caller (DRIFT_SPEC §3, §4).
      return result(onTaskDrift(since), {
        recovered: true,
        ...(drift.episodeId !== undefined && { episodeId: drift.episodeId }),
      });
    }
  }
}

/**
 * RECOVERING → DRIFTED keeps the **same** episode (D-044): coming back for ten
 * seconds and leaving again is one drift, not two. The accumulator returns to the
 * crossing value, where it is meaningless until the next RELEVANT context resets it.
 */
function backToDrifted(drift: DriftState, since: number, t: DriftThresholds): DriftState {
  return { ...drift, phase: "DRIFTED", since, accumulatedMs: t.driftMs };
}

/** Step 2: apply the context being entered (DRIFT_SPEC §3's four observed transitions). */
function enter(drift: DriftState, entering: DriftContext, at: number, t: DriftThresholds): DriftState {
  const kind = contextKind(entering);
  const since = Math.max(drift.since, at);
  switch (drift.phase) {
    case "ON_TASK":
      // UNCERTAIN never starts DRIFT_PENDING (D-004), which `contextKind` already says.
      return kind === "irrelevant" ? { phase: "DRIFT_PENDING", since, accumulatedMs: 0 } : drift;
    case "DRIFT_PENDING":
      return kind === "relevant" ? onTaskDrift(since) : drift;
    case "DRIFTED":
      return kind === "relevant" ? { ...drift, phase: "RECOVERING", since, accumulatedMs: 0 } : drift;
    default:
      // RECOVERING
      return kind === "irrelevant" ? backToDrifted(drift, since, t) : drift;
  }
}

/**
 * A DRIFTED or RECOVERING phase with no `episodeId` is a drift that was never
 * counted — only possible in a record written before this evaluator existed, or one
 * hand-edited. Minting the id and counting the episode once is the honest repair, and
 * it keeps the invariant the recovery event depends on: every closed episode has an id.
 */
function repair(drift: DriftState, newId: () => string): DriftResult {
  if (drift.episodeId !== undefined) return result(drift);
  if (drift.phase !== "DRIFTED" && drift.phase !== "RECOVERING") return result(drift);
  return result({ ...drift, episodeId: newId() }, { opened: 1 });
}

/**
 * One evaluation: settle the interval that is ending, then apply the context that is
 * beginning. `at` is the transition's **own** time, never `now` (DRIFT_SPEC §3).
 *
 * `leaving` and `entering` are the same context for a tick (nothing changed), differ
 * for an observation or an attention change, and `entering` is `undefined` when the
 * session is leaving ACTIVE (pause, break, end) — see `closeDrift`.
 */
export function evaluateDrift(
  drift: DriftState,
  leaving: DriftContext,
  entering: DriftContext,
  at: number,
  t: DriftThresholds,
  newId: () => string,
): DriftResult {
  const fixed = repair(drift, newId);
  const settled = settle(fixed.drift, leaving, at, t, newId);
  const next = enter(settled.drift, entering, at, t);
  // "A tick that changes nothing writes nothing" (ARCHITECTURE §7, §9): when the
  // evaluation moved neither the phase, the accumulator nor the episode, the **old**
  // `since` is kept, so the state is byte-identical and the engine skips the write.
  //
  // It is kept only while the context the accumulator is leaving counts the same way
  // as the one it is entering. The interval that was skipped belongs to the leaving
  // context, and the next evaluation charges everything since `since` by the rule of
  // the context that is leaving *then*: freezing `since` across a change of rule would
  // charge a paused interval to the context that followed it — nine minutes away from
  // the keyboard would have been credited as recovery the moment the user came back.
  // When the two rules differ the state has changed anyway (the attention or the open
  // context moved), so keeping `since` current costs no extra write.
  const same =
    next.phase === drift.phase &&
    next.accumulatedMs === drift.accumulatedMs &&
    next.episodeId === drift.episodeId &&
    contextKind(leaving) === contextKind(entering);
  return {
    ...settled,
    drift: same ? drift : next,
    opened: fixed.opened + settled.opened,
  };
}

/**
 * Pause, break, resume and session end: settle at the transition's own time, then
 * close the episode and return to ON_TASK (ARCHITECTURE §5.4, DRIFT_SPEC §3). The
 * settle comes first, so a threshold the user actually crossed before pausing is
 * still counted — which is what "after settling the accumulator at the transition's
 * own time" asks for.
 */
export function closeDrift(
  drift: DriftState,
  leaving: DriftContext,
  at: number,
  t: DriftThresholds,
  newId: () => string,
): DriftResult {
  const settled = evaluateDrift(drift, leaving, undefined, at, t, newId);
  return { ...settled, drift: onTaskDrift(Math.max(settled.drift.since, at)) };
}
