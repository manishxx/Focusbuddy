/**
 * The intervention policy (ALERT_SPEC v1.0, Day 15): one function decides whether a
 * drift episode is interrupted, at what level, or — with a named reason — not at all.
 *
 * Pure, like `src/core/classify` and `src/core/session/drift.ts`: no `chrome`, no clock
 * (`now` comes in), no storage, no randomness. The intervention id comes from a
 * caller-supplied generator, the way `ctx.newId` works in the reducer.
 *
 * **Every silence has a named reason** (§1.2). There is no early `return` here that an
 * assertion cannot see: each check returns a `SilenceReason`, so a test can pin *why*
 * the product stayed quiet. Day 14 is the standing argument for that rule — thirteen
 * days of green tests said a notification worked, and it had never once fired.
 *
 * ### Deviation from ALERT_SPEC §2's declared signature
 * §2 declares `decideAlert(state, prefs, now)`. That signature cannot produce the
 * `interventionId` the `deliver` decision carries: core has no id source, and minting one
 * in here would mean `Math.random()` or a counter in module scope, both of which the
 * purity rules forbid. A fourth argument carries the generator, and the deliverable
 * ceiling with it (see `AlertContext`). Making it **required** rather than optional is
 * deliberate: a caller still written to the three-argument contract fails to compile,
 * loudly, instead of silently receiving a wrong level.
 */
import type { ActiveState, InterventionLevel, Mode, Preferences } from "../types";
import { inQuietHours } from "./quiet";

export type SilenceReason =
  | "not_drifted" // the phase is not DRIFTED: there is nothing to alert about
  | "muted" // policy.mutedUntil is in the future (FR-I11)
  | "cooldown" // inside the mode's cooldown since the last delivery (FR-I2, FR-I3)
  | "hourly_cap" // maxPerHour, or the hard ceiling of 6 (FR-I7)
  | "session_cap" // maxPerSession (FR-I7)
  | "episode_repeats" // this episode has had its repeats (FR-I7)
  | "already_pending" // an intervention is created and not yet settled (§4)
  | "not_active"; // paused, on break, ending, or no session (FR-I7 via AC-08)

export type AlertDecision =
  | {
      kind: "deliver";
      level: InterventionLevel;
      clampedFrom?: InterventionLevel;
      interventionId: string;
      episodeId: string;
      repeat: number;
    }
  | { kind: "silent"; reason: SilenceReason };

/**
 * The two things the decision needs that are not state, preferences or the instant.
 *
 * `newId` is structurally the reducer's `ctx.newId`, so the reducer can pass its own
 * `ctx` straight in.
 *
 * `maxLevel` is the **deliverable ceiling**: the highest rung of §3's ladder the shell
 * can actually perform on this build. It is an argument and not a field on `Preferences`
 * on purpose. What the shell can do is a property of the build and of the runtime grant
 * (is there an offscreen document, has Day 16 shipped the overlay, did the user allow
 * notifications), not of the user's wishes; putting it in `Preferences` would make it
 * stored, validated and editable, and would let a record written by a later build claim
 * that level 3 is deliverable on one that cannot deliver it — the exact invisible
 * under-service D-067 forbids. As an argument it is stated at the call site, so raising
 * the ceiling on Day 16 and Day 17 is one line in the shell and no migration anywhere.
 * It defaults to `DELIVERABLE_LEVEL_TODAY`, which is what this build can do, so a caller
 * that omits it gets the honest answer rather than an optimistic one.
 */
export type AlertContext = {
  /** Random id source; must match ^[A-Za-z0-9_-]{1,64}$ (DATA_MODEL §8.1). */
  newId: () => string;
  maxLevel?: InterventionLevel;
};

/** §5.1: the hourly window, in milliseconds. */
export const HOUR_MS = 3_600_000;

/** §5.1: the hard ceiling on deliveries per hour, in **every** mode (D-070). */
export const HARD_MAX_PER_HOUR = 6;

/** §5.1: after the first alert, an episode gets at most this many repeats. */
export const MAX_REPEATS_PER_EPISODE = 2;

/** The top of §3's ladder. */
export const MAX_LEVEL: InterventionLevel = 3;

/** §3: the two channels that exist today are level 0 and level 1. */
export const DELIVERABLE_LEVEL_TODAY: InterventionLevel = 1;

/** §5.2: inside quiet hours an intervention is visual only, i.e. level 1 at most. */
export const QUIET_HOURS_LEVEL: InterventionLevel = 1;

/**
 * §5.1/§3: the per-mode cooldown floor, **enforced here and not trusted to the prefs
 * validator** (D-070), because a value stored before a validator change must not be able
 * to interrupt someone every minute. Gentle 10 and strict 3 are §3's; adaptive's 5 is
 * ALERT_SPEC's one omission here and comes from the validator's own minimum
 * (`storage/validate.ts`, `cooldownMin.adaptive`).
 */
export const COOLDOWN_FLOOR_MIN: Readonly<Record<Mode, number>> = Object.freeze({
  gentle: 10,
  adaptive: 5,
  strict: 3,
});

/** The defaults (DATA_MODEL §2), used only when the stored value is not a finite number. */
export const COOLDOWN_DEFAULT_MIN: Readonly<Record<Mode, number>> = Object.freeze({
  gentle: 15,
  adaptive: 10,
  strict: 5,
});

/** Defaults for the two caps, used only when the stored value is not a finite number. */
export const DEFAULT_MAX_PER_HOUR = 4;
export const DEFAULT_MAX_PER_SESSION = 12;

const MINUTE_MS = 60_000;

/**
 * The cooldown for a mode, in milliseconds: the stored minutes, floored per mode. The
 * validator guarantees the *shape* of `cooldownMin`; it does not guarantee the value,
 * which is the whole point of the floor (§5.1).
 */
export function cooldownMs(prefs: Preferences, mode: Mode): number {
  const stored = prefs.cooldownMin[mode];
  const minutes = Number.isFinite(stored) ? Math.max(COOLDOWN_FLOOR_MIN[mode], stored) : COOLDOWN_DEFAULT_MIN[mode];
  return minutes * MINUTE_MS;
}

/** §5.1: `prefs.maxPerHour`, under the hard ceiling of 6 that no mode may exceed. */
export function hourlyLimit(prefs: Preferences): number {
  const stored = Number.isFinite(prefs.maxPerHour) ? prefs.maxPerHour : DEFAULT_MAX_PER_HOUR;
  return Math.max(0, Math.min(HARD_MAX_PER_HOUR, Math.floor(stored)));
}

/** §5.1: `prefs.maxPerSession`. No hard ceiling: a session cap only ever reduces alerts. */
export function sessionLimit(prefs: Preferences): number {
  const stored = Number.isFinite(prefs.maxPerSession) ? prefs.maxPerSession : DEFAULT_MAX_PER_SESSION;
  return Math.max(0, Math.floor(stored));
}

/**
 * §5.1: `deliveredAt` entries within 3,600,000 ms of `now`.
 *
 * An entry *after* `now` — a clock that went backwards, or a record moved between
 * machines — counts too (`now - t` is then negative, and negative is below the window).
 * Of the two ways to be wrong about a skewed timestamp, counting it is the one that
 * cannot interrupt someone more often than the cap allows.
 */
export function deliveriesInLastHour(deliveredAt: readonly number[], now: number): number {
  let n = 0;
  for (const t of deliveredAt) {
    if (now - t < HOUR_MS) n += 1;
  }
  return n;
}

/**
 * §3's ladder. `repeat` is the number of alerts **already delivered in this episode**, so
 * the first alert of an episode has `repeat === 0`.
 *
 * - **Gentle** delivers level 1 and never escalates.
 * - **Strict** starts at level 1 and escalates one level per repeat within the episode,
 *   to 3.
 * - **Adaptive** behaves as Gentle today (D-071). This is a decision, not an omission:
 *   escalating on an *ignored* alert needs a definition of "ignored" that Day 20 owns
 *   (ALERT_SPEC §5.3), and `policy.level` is already written so Day 20 needs no
 *   migration. Hence `mode !== "strict"` below rather than a list of two modes — a
 *   fourth mode would have to choose explicitly.
 */
const LADDER: readonly InterventionLevel[] = [1, 2, 3];

export function decidedLevel(mode: Mode, repeat: number): InterventionLevel {
  if (mode !== "strict") return 1;
  const rung = Math.min(Math.max(0, Math.floor(repeat)), LADDER.length - 1);
  return LADDER[rung] ?? MAX_LEVEL;
}

/**
 * The highest level that may actually be delivered right now: the shell's ceiling, and
 * quiet hours, whichever is lower (§0/D-067, §5.2).
 */
export function deliverableCeiling(prefs: Preferences, now: number, maxLevel?: InterventionLevel): InterventionLevel {
  const shell = maxLevel ?? DELIVERABLE_LEVEL_TODAY;
  if (!inQuietHours(prefs.quietHours, now)) return shell;
  return shell < QUIET_HOURS_LEVEL ? shell : QUIET_HOURS_LEVEL;
}

/**
 * True when the mode's ladder cannot reach its top rung on this build — a Strict session
 * on a build with no sound and no overlay.
 *
 * ALERT_SPEC ties the `alert_channel_unavailable` notice to a *clamp*, i.e. to
 * `clampedFrom` appearing on a decision. That leaves a hole the spec's own §0 forbids:
 * a Strict user whose session produces exactly one alert is never clamped (the first
 * rung is level 1, which this build can deliver) and is therefore never told that the
 * rest of their ladder is inert. The honest trigger is the mode plus the ceiling, which
 * is known before any alert is decided. The shell owns the notice, so this is exported
 * for it rather than acted on here.
 */
export function ladderCapped(mode: Mode, maxLevel?: InterventionLevel): boolean {
  const shell = maxLevel ?? DELIVERABLE_LEVEL_TODAY;
  return decidedLevel(mode, MAX_REPEATS_PER_EPISODE) > shell;
}

const silent = (reason: SilenceReason): AlertDecision => ({ kind: "silent", reason });

/**
 * Decide what to do about the current drift (ALERT_SPEC §2).
 *
 * **§2.1's order is part of the contract**, and is the order of the checks below:
 * `not_active` → `muted` → `not_drifted` → `already_pending` → `episode_repeats` →
 * `cooldown` → `session_cap` → `hourly_cap`. The user's own choices come first, so a
 * muted session never reports a cap. `tests/unit/policy/order.test.ts` walks a state
 * that satisfies all eight conditions and relaxes them one at a time, so a reordering of
 * these lines fails a test rather than quietly changing what a user is told.
 *
 * Nothing here mutates `state`, writes `pending` or counts a delivery: §4 keeps all of
 * that in the reducer, which persists `pending` *before* the effect runs.
 */
export function decideAlert(state: ActiveState, prefs: Preferences, now: number, ctx: AlertContext): AlertDecision {
  const { session, policy, drift } = state;

  // 1. not_active — paused, on break, ending (AC-08). `ending` is checked as well as the
  // state, because a record carrying an end instant is a session on its way out whatever
  // its state says.
  if (session.state !== "ACTIVE" || session.ending !== undefined) return silent("not_active");

  // 2. muted — the user's own choice, before every cap and cooldown (FR-I11, §2.1).
  if (policy.mutedUntil !== undefined && policy.mutedUntil > now) return silent("muted");

  // 3. not_drifted — DRIFT_PENDING, RECOVERING and ON_TASK all mean there is nothing to
  // alert about. RECOVERING included: the user has already come back.
  if (drift.phase !== "DRIFTED") return silent("not_drifted");
  const { episodeId } = drift;
  // DRIFTED with no episode id is a drift that was never counted. `repair()` in
  // session/drift.ts mints one on every evaluation, so the reducer cannot reach this —
  // but a hand-edited or pre-Day-12 record can, and there is nothing here to key the
  // repeat count to. Alerting anyway would mean a fresh id on every call and an
  // unbounded conversation, so: nothing to alert about, which is this reason's own
  // wording in §2.
  if (episodeId === undefined) return silent("not_drifted");

  // 4. already_pending — one intervention is in flight; §4 settles it before another.
  if (state.pending !== undefined) return silent("already_pending");

  // 5. episode_repeats — the first alert plus at most two repeats (§5.1). §4.3 raises
  // `repeatsByEpisode[episodeId]` on every *shown* delivery, the first included, so this
  // count is "alerts delivered in this episode" and the first alert sees 0.
  const delivered = policy.repeatsByEpisode[episodeId] ?? 0;
  if (delivered >= 1 + MAX_REPEATS_PER_EPISODE) return silent("episode_repeats");

  // 6. cooldown — since the last delivery in this session, in any episode.
  if (policy.lastDeliveredAt !== undefined && now - policy.lastDeliveredAt < cooldownMs(prefs, session.mode)) {
    return silent("cooldown");
  }

  // 7. session_cap, then 8. hourly_cap.
  if (policy.sessionCount >= sessionLimit(prefs)) return silent("session_cap");
  if (deliveriesInLastHour(policy.deliveredAt, now) >= hourlyLimit(prefs)) return silent("hourly_cap");

  // The decision itself. The level is decided in full — that is the part being specified
  // and tested — and then clamped to what can be delivered, with `clampedFrom` carrying
  // the decision that was not kept (§0/D-067, §5.2). Suppression nobody can see is the
  // same bug as Day 14's unpublished drift phase.
  const decided = decidedLevel(session.mode, delivered);
  const ceiling = deliverableCeiling(prefs, now, ctx.maxLevel);
  const level = decided <= ceiling ? decided : ceiling;
  return {
    kind: "deliver",
    level,
    interventionId: ctx.newId(),
    episodeId,
    repeat: delivered,
    ...(level < decided && { clampedFrom: decided }),
  };
}
