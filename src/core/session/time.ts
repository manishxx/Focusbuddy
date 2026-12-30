/**
 * Session time math (ARCHITECTURE §5.1.1 "Time"). Persisted timestamps are the
 * source of truth; nothing here reads a clock.
 *
 *   elapsedMs   = now − startedAt − Σ closed pauses − (open pause ? now − open.from : 0)
 *   totalMs     = (plannedMin + extensionsMin) × 60 000
 *   remainingMs = max(0, totalMs − elapsedMs)
 *   endsAt      = now + remainingMs with no open pause; with one (PAUSED or ON_BREAK):
 *                 open.from + remainingMs (frozen, D-055 — the clock is stopped, so the
 *                 instant it ends must stop with it)
 */
import type { ActiveSession, PauseKind } from "../types";

export const MINUTE_MS = 60_000;

/**
 * A duration in words: "0 min", "45 min", "1 h", "2 h 5 min" (UX_GUIDELINES U6, whole
 * minutes and no ticking seconds).
 *
 * It **rounds up**, so "1 min" is shown until the time is really up and no surface ever
 * says "0 min left" while a session still has time on it. This is the single definition of
 * the rule: the service worker's notifications and tooltips reach it through
 * `src/shell/engine/format.ts`, and the side panel calls it directly. It lives in core
 * because it is arithmetic and string building, and needs no clock, no time zone, no
 * `chrome` and no DOM (D-013 review: two copies of one formatting rule is how Day 09's
 * host normalisation and Day 12's exclusion bug both happened).
 */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / MINUTE_MS));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}
/** A pause this long ends the session with stale_pause (§5.1). */
export const STALE_PAUSE_MS = 4 * 60 * MINUTE_MS;
/** BR-3: the single "Break's over?" repeat comes 5 min after the first prompt. */
export const BREAK_PROMPT_DELAY_MS = 5 * MINUTE_MS;
/** Auto-pause for absence (§5.1, BR-1 amended). */
export const LOCKED_AUTO_PAUSE_MS = 10 * MINUTE_MS;
export const IDLE_AUTO_PAUSE_MS = 30 * MINUTE_MS;
/** Reconciliation: a browser-closed gap longer than this is added to awayMs (D-022). */
export const AWAY_GAP_MS = 2 * MINUTE_MS;
/** Reconciliation: a browser-closed gap this long auto-pauses the session (D-022, D-016). */
export const AWAY_AUTO_PAUSE_MS = 10 * MINUTE_MS;
/** fb.tick period (ARCHITECTURE §7). */
export const TICK_PERIOD_MIN = 0.5;
/** A tick refreshes lastSeenAt once it is this old (see the report: the away gap stays < AWAY_GAP_MS). */
export const LAST_SEEN_REFRESH_MS = MINUTE_MS;
/** Sessions are at most 8 h including extensions (DATA_MODEL §8.1). */
export const MAX_TOTAL_MIN = 480;

type Pauses = ActiveSession["pauses"];

/** The open pause (no `to`), if any. At most one exists (invariant). */
export function openPause(s: Pick<ActiveSession, "pauses">): Pauses[number] | undefined {
  return s.pauses.find((p) => p.to === undefined);
}

export function totalMs(s: Pick<ActiveSession, "plannedMin" | "extensionsMin">): number {
  return (s.plannedMin + s.extensionsMin) * MINUTE_MS;
}

/** Sum of pause time up to `now` (an open pause counts until `now`), optionally of one kind. */
export function pausedMs(s: Pick<ActiveSession, "pauses">, now: number, kind?: PauseKind): number {
  let sum = 0;
  for (const p of s.pauses) {
    if (kind !== undefined && p.kind !== kind) continue;
    const end = p.to ?? Math.max(now, p.from);
    sum += Math.max(0, end - p.from);
  }
  return sum;
}

export function elapsedMs(s: Pick<ActiveSession, "startedAt" | "pauses">, now: number): number {
  return Math.max(0, now - s.startedAt - pausedMs(s, now));
}

export function remainingMs(s: ActiveSession, now: number): number {
  return Math.max(0, totalMs(s) - elapsedMs(s, now));
}

/**
 * The instant the session's own clock runs out.
 *
 * D-055: the freeze is conditioned on **the open pause, not on the state**. `remainingMs`
 * is already frozen whenever a pause is open — `pausedMs` counts that pause up to `now`,
 * so the two `now` terms cancel — and `ON_BREAK` carries an open pause of kind `break`
 * exactly as `PAUSED` carries one of kind `pause`. Returning `now + remaining` for a break
 * published a moving instant for a frozen remainder, so a reader computing `endsAt − now`
 * watched a break spend time the session was not spending (API_CONTRACTS §6).
 *
 * A session cannot be ACTIVE with an open pause (reducer invariant, asserted in
 * tests/unit/session/property.test.ts), so this does not change the ACTIVE answer.
 */
export function endsAt(s: ActiveSession, now: number): number {
  const open = openPause(s);
  if (open !== undefined) return open.from + remainingMs(s, open.from);
  return now + remainingMs(s, now);
}

/** The moment the session clock reached totalMs (≤ now when remaining is 0). */
export function naturalEndAt(s: ActiveSession, now: number): number {
  const over = elapsedMs(s, now) - totalMs(s);
  return over > 0 ? Math.max(s.startedAt, now - over) : now;
}
