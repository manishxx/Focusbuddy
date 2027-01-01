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
 * purity rules forbid. A fourth argument carries the generator, and the set of channels
 * the shell can deliver with it (see `AlertContext`). Making it **required** rather than
 * optional is deliberate: a caller still written to the three-argument contract fails to
 * compile, loudly, instead of silently receiving a wrong level.
 */
import type { ActiveState, DeliveryChannel, InterventionLevel, Mode, Preferences } from "../types";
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
 * The channels the shell can deliver **at this instant** (ADR-0009).
 *
 * The element type is `DeliveryChannel`, the same union `InterventionRecord.deliveredVia`
 * is written in, rather than a second union of its own. The two questions differ — this
 * one is prospective ("what can carry a check-in"), `deliveredVia` is retrospective
 * ("what did") — but the one thing that must never drift between them is the *spelling*
 * of `sound` and `overlay`: a ladder that asked for `"overlay"` while the record claimed
 * `"over-lay"` would type-check and be wrong for ever. One union, pinned once, and
 * `RUNG_CHANNELS` below is the single place that says which of those words name a rung.
 * `DeliveryChannel` also carries `"page"`, which names no rung; a set is allowed to hold
 * channels the ladder never asks about, because deliverability only ever asks whether
 * the channels a rung *does* name are present.
 */
export type DeliverableChannels = ReadonlySet<DeliveryChannel>;

/**
 * The two things the decision needs that are not state, preferences or the instant.
 *
 * `newId` is structurally the reducer's `ctx.newId`, so the reducer can pass its own
 * `ctx` straight in.
 *
 * `channels` is what the shell can actually deliver right now (ADR-0009, superseding
 * D-073's `maxLevel`). It is an argument and not a field on `Preferences` on purpose.
 * What the shell can do is a property of the build and of the runtime grant (is there an
 * offscreen document, is the overlay switched on, is the host permission still granted,
 * can this tab run a content script at all), not of the user's wishes; putting it in
 * `Preferences` would make it stored, validated and editable, and would let a record
 * written by a later build claim that level 3 is deliverable on one that cannot deliver
 * it — the exact invisible under-service D-067 forbids.
 *
 * **It is required, and there is no default.** D-073 made `decideAlert` required in
 * `EngineOptions` for this reason, and the reason is stronger here: a default set could
 * only be the channels that are unconditional, which from Day 16 means a default that
 * omits the overlay this build *has*. A caller who forgot to pass the set would then
 * deliver notifications to a user who switched the overlay on, and never see a failure —
 * a channel that exists, is tested, and nobody can reach, which is the D-072 fault
 * ADR-0009 rejects by name. A missing argument must be a compile error instead.
 *
 * **Nothing here caches it.** The overlay's availability is per *intervention*: the user
 * can revoke the host permission between two check-ins, and the drifted tab may be one no
 * content script can run in. The set is therefore passed in on every call, and is never
 * stored, derived once per session, or memoised.
 */
export type AlertContext = {
  /** Random id source; must match ^[A-Za-z0-9_-]{1,64}$ (DATA_MODEL §8.1). */
  newId: () => string;
  channels: DeliverableChannels;
};

/** §5.1: the hourly window, in milliseconds. */
export const HOUR_MS = 3_600_000;

/** §5.1: the hard ceiling on deliveries per hour, in **every** mode (D-070). */
export const HARD_MAX_PER_HOUR = 6;

/** §5.1: after the first alert, an episode gets at most this many repeats. */
export const MAX_REPEATS_PER_EPISODE = 2;

/** The top of §3's ladder. */
export const MAX_LEVEL: InterventionLevel = 3;

/** The bottom of §3's ladder: the lowest level a delivery can be recorded at. */
export const MIN_LEVEL: InterventionLevel = 1;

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
 * §3's rungs, as the channels each one **introduces** (ADR-0009).
 *
 * Level 0's channels — the badge and the panel's status row — name no entry here because
 * they are unconditional: the shell always has a badge and always publishes a snapshot,
 * so no set can be missing them.
 *
 * ### Why a rung names only the channel it adds, and not its lower rungs' as well
 * ADR-0009 can be read two ways on this, and the two readings disagree. Its prose says
 * "Level 2 names `sound`… Level 3 names `overlay`" — each rung naming its own addition —
 * while the brief that commissioned this change says level 3 "names the overlay **as
 * well**", which reads as cumulative. Cumulative cannot be what is meant: under it level
 * 3 names `sound` too, so today's set would make level 3 undeliverable and clamp it to
 * level 1 — the direct opposite of the behaviour ADR-0009 states three times, settles its
 * Strict walk-through on ("Alert 3 → the overlay"), and names as the assertion this whole
 * change exists to make expressible. So: each rung names what it introduces.
 *
 * The cost is stated rather than hidden. A level-3 delivery today carries the overlay and
 * the notification but **not** the sound, so it is not §3's full level-3 rung, and it is
 * recorded as level 3 with no `clampedFrom`. ADR-0009 accepts that knowingly: what is
 * monotonic is what the person is actually given, the integer labels are an
 * implementation detail, and the record is free to read 1, 1, 3. Day 17 adds `sound` to
 * the set and the question stops being askable.
 */
export const RUNG_CHANNELS: Readonly<Record<InterventionLevel, readonly DeliveryChannel[]>> = Object.freeze({
  1: Object.freeze(["notification"] as const),
  2: Object.freeze(["sound"] as const),
  3: Object.freeze(["overlay"] as const),
});

/** ADR-0009: a level is deliverable when **every** channel its rung names is in the set. */
export function levelIsDeliverable(level: InterventionLevel, channels: DeliverableChannels): boolean {
  return RUNG_CHANNELS[level].every((c) => channels.has(c));
}

/**
 * The highest rung at or below `upTo` that the set can deliver, or `undefined` when it
 * can deliver none of them.
 *
 * It walks **down** from `upTo` rather than up from the bottom, because the ladder is no
 * longer a prefix of what the shell can do: with `{badge, panel, notification, overlay}`
 * and no sound, rung 2 is a hole between two rungs that work, and "the first rung that
 * fails" is not an answer to this question.
 */
export function highestDeliverableLevel(
  channels: DeliverableChannels,
  upTo: InterventionLevel,
): InterventionLevel | undefined {
  for (let i = LADDER.length - 1; i >= 0; i -= 1) {
    const rung = LADDER[i];
    if (rung !== undefined && rung <= upTo && levelIsDeliverable(rung, channels)) return rung;
  }
  return undefined;
}

/**
 * What a decided level actually becomes: `decided` itself when the shell can deliver it,
 * and the highest deliverable level below it when it cannot (ADR-0009, §0/D-067, §5.2).
 *
 * This replaces `deliverableCeiling`, and replaces rather than wraps it, because a single
 * integer ceiling can no longer answer the question. With `{badge, panel, notification,
 * overlay}` the highest deliverable level is 3, so a ceiling of 3 would wave level 2
 * through and hand the shell a sound it does not have, and a ceiling of 1 would leave the
 * overlay unreachable. The clamp has to be asked about the decided level, not the build.
 *
 * ### How quiet hours compose with the set
 * Quiet hours **cap the decided level at `QUIET_HOURS_LEVEL` first**, and the channel set
 * clamps whatever survives that cap. Both steps only ever lower the level, so their order
 * cannot change the answer's direction — but it is stated, and tested, because the other
 * order is a different function. At 3 a.m. the user asked for a visual check-in, so the
 * decision is capped to level 1 and the set is then asked whether level 1 can be
 * delivered; the set is never allowed to carry a level 3 past a quiet window because
 * level 2 happens to be the rung that is missing.
 *
 * A set that can deliver no rung at all — one with no `notification`, which §5.2's cap
 * also reduces to — still yields `MIN_LEVEL`. Level 0's channels are unconditional, so the
 * badge and the panel carry the check-in, and whether the notification itself reached the
 * user is a *delivery* fact the record already tells the truth about: the reducer's
 * `DELIVERED_VIA` writes `["panel"]` for a notification Chrome refused and does not claim
 * the channel (D-077). Decision time is the wrong place to pretend to know that.
 */
export function deliverableLevel(
  decided: InterventionLevel,
  prefs: Preferences,
  now: number,
  channels: DeliverableChannels,
): InterventionLevel {
  const capped: InterventionLevel =
    inQuietHours(prefs.quietHours, now) && decided > QUIET_HOURS_LEVEL ? QUIET_HOURS_LEVEL : decided;
  return highestDeliverableLevel(channels, capped) ?? MIN_LEVEL;
}

/**
 * Every rung this mode's ladder can reach, bottom to top.
 *
 * Gentle and Adaptive answer `[1]`: `decidedLevel` returns 1 for any mode but Strict, so
 * their ladder is the notification and nothing else. Strict answers `[1, 2, 3]`.
 *
 * It exists so that the question "is anything about this ladder undeliverable" and the
 * question "which channels is it missing" are answered over the **same list of rungs**
 * (D-117). The shell used to enumerate `[1, 2, 3]` itself and filter it against
 * `decidedLevel`, which is this function written out in a file that cannot see `LADDER`.
 */
export function ladderRungs(mode: Mode): InterventionLevel[] {
  const top = decidedLevel(mode, MAX_REPEATS_PER_EPISODE);
  return LADDER.filter((rung) => rung <= top);
}

/**
 * The channels these rungs name that the set cannot deliver, in rung order.
 *
 * With `ladderRungs` this is the product's whole answer about a ladder with a hole in it:
 * **empty means nothing is missing**, and what is in it is what the user has given up. The
 * shell gates on that emptiness and `ladderNotice` picks the sentence from the contents, so
 * the question "is there anything to say" and the question "what is it" are one fact read
 * twice rather than two facts that can disagree (D-117).
 *
 * ### Why there is no `ladderCapped` boolean any more (D-119)
 * There was one, and it answered "can this mode's ladder reach its top rung" — then, after
 * D-117, "is any rung of it undeliverable". Both were this function's emptiness with the
 * detail thrown away, and the detail is what the shell needs: it subtracts the channels
 * whose availability is **not yet determined** (D-105) before deciding whether to speak, so
 * that a channel nobody has asked about cannot become a rung the user is told they gave up.
 * A boolean cannot be narrowed that way, so the shell had to narrow afterwards — and B-024
 * is a bug that lived in exactly that one-step gap. Under the old top-rung gate the window
 * was nearly unreachable; a gate that opens in more cases makes it live.
 *
 * So the boolean lost its last caller, and an exported policy predicate the product never
 * consults is what made D-096 inert and B-015 possible. It is gone rather than kept for the
 * spec's sake: ALERT_SPEC §0 and ADR-0009 name it and are the architect's to update, because
 * a spec that outlives the code it describes is how a spec comes to describe a product that
 * does not exist.
 *
 * **Gentle and Adaptive are empty for every set this product can produce.** Their ladder is
 * `[1]`, rung 1 is the notification, and every shippable build has notifications. D-102 is
 * the record of getting that wrong once.
 */
export function missingChannels(
  levels: readonly InterventionLevel[],
  channels: DeliverableChannels,
): DeliveryChannel[] {
  return levels.flatMap((l) => RUNG_CHANNELS[l].filter((c) => !channels.has(c)));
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

  // 6. cooldown — since the last delivery, in any episode, and since ADR-0010 **not only
  // in this session**: `lastDeliveredAt` is seeded at `session.start` from the hour before
  // it, so a new session begins inside the old one's cooldown. Someone interrupted a minute
  // ago should not buy a fresh interruption by stopping and starting (D-090).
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
  const level = deliverableLevel(decided, prefs, now, ctx.channels);
  return {
    kind: "deliver",
    level,
    interventionId: ctx.newId(),
    episodeId,
    repeat: delivered,
    ...(level < decided && { clampedFrom: decided }),
  };
}
