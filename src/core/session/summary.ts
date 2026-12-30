/**
 * `SessionRecord` from a session's own times **and its segments** (DRIFT_SPEC §6,
 * AC-14, AC-19). Pure: the shell reads the rows and hands them over, and reads them
 * **before** the purge (DATA_MODEL §4).
 *
 * Every number comes from a record, not from a counter in memory, except
 * `driftEpisodes` and `recoveries` (§5), which exist because the segments they would
 * be derived from are purged when the summary is committed.
 *
 * Minutes are whole minutes, rounded, each bucket rounded on its own.
 */
import type { ActiveState, EndReason, InterventionRecord, Segment, SessionRecord, SessionSummary } from "../types";
import { elapsedMs, MINUTE_MS, pausedMs } from "./time";

const minutes = (ms: number): number => Math.max(0, Math.round(ms / MINUTE_MS));

/** `relevantHosts` holds at most this many hosts (DATA_MODEL §2). */
export const RELEVANT_HOSTS_MAX = 10;

/**
 * D-045: at or above this share of **attended** time (see `mostlyPrivate`), the
 * summary's wording must say the time went to sites Focus Buddy deliberately does not
 * record. A fifth.
 */
export const PRIVATE_TIME_SHARE = 1 / 5;

type Buckets = {
  focusedMs: number;
  driftMs: number;
  uncertainMs: number;
  excludedMs: number;
  idleMs: number;
  hosts: Map<string, number>;
};

/**
 * One segment's contribution.
 *
 * - `IDLE` and `LOCKED` time goes to `idleMin` **instead of** its class bucket
 *   (AC-19, D-044). `BROWSER_UNFOCUSED` does not: the user is at the machine, so that
 *   time stays in its class bucket.
 * - An **unclosed** row (`end` undefined) runs to the caller's limit, which is the
 *   next row's start where there is one (review M1). A row with no `end` is a row the
 *   session never closed — after a crash, or because the browser was closed — and
 *   running every such row to `endedAt` once counted the same minutes in two buckets:
 *   two rows, one unclosed, produced 110 focused minutes in a 60-minute session.
 * - `AWAY` (the browser was closed) is counted in neither: `awayMin` already holds it
 *   from `awayMs`, and counting it here as well would report the same minutes twice.
 *   No code path writes an AWAY segment today — the startup close ends the row at
 *   `lastSeenAt` (D-036 C2) — but the validator accepts one, so the rule is explicit.
 */
function addSegment(b: Buckets, seg: Segment, startedAt: number, endedAt: number): void {
  const from = Math.min(Math.max(seg.start, startedAt), endedAt);
  const to = Math.min(Math.max(seg.end ?? endedAt, from), endedAt);
  const ms = to - from;
  if (ms <= 0) return;
  if (seg.attention === "AWAY") return;
  if (seg.attention === "IDLE" || seg.attention === "LOCKED") {
    b.idleMs += ms;
    return;
  }
  switch (seg.class) {
    case "RELEVANT":
      b.focusedMs += ms;
      // Hostless RELEVANT time (an incognito window, FR-M5) counts as focused but
      // names no host: invariant 2 keeps the host off those rows in the first place.
      if (seg.host !== undefined) b.hosts.set(seg.host, (b.hosts.get(seg.host) ?? 0) + ms);
      return;
    case "LIKELY_IRRELEVANT":
      b.driftMs += ms;
      return;
    case "UNCERTAIN":
      b.uncertainMs += ms;
      return;
    default:
      b.excludedMs += ms;
  }
}

/**
 * The top hosts by time, hosts only (security finding 13: history keeps no record of
 * which *distracting* sites were visited). Ties break on the host name, so the list is
 * deterministic. A host with under half a minute would be listed as "0 min", which is
 * noise, so it is left out — its time is still in `focusedMin`.
 */
function topHosts(hosts: Map<string, number>): SessionSummary["relevantHosts"] {
  return [...hosts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, RELEVANT_HOSTS_MAX)
    .map(([host, ms]) => ({ host, minutes: minutes(ms) }))
    .filter((h) => h.minutes > 0);
}

/**
 * D-045 / DRIFT_SPEC §6.1: does this summary have to say that the time went to sites
 * Focus Buddy deliberately does not record? If someone's own task is their health,
 * their money, a legal matter or a job search, every page they visit is EXCLUDED by
 * design, `focusedMin` is 0 and `relevantHosts` is empty — and a summary that reads
 * "0 minutes focused" is both false and unkind to exactly the person the exclusion
 * list exists to protect.
 *
 * It lives here, next to the number, so the Day 13 screen and any later caller read
 * one rule rather than each inventing a threshold.
 *
 * The comparison is against **attended** time — focused, drift, uncertain and excluded
 * — and not against idle time (review M3). Idle minutes are in the session either way,
 * so counting them in the denominator made the rule abandon the person it was written
 * for: ten excluded minutes inside an hour that was otherwise idle fell under the fifth
 * and the summary went back to "about 0 min was on task". And when there is no focused
 * time at all but there is excluded time, no ratio is needed: the excluded pages are
 * the only account of that session there will ever be.
 */
export function mostlyPrivate(
  summary: Pick<SessionSummary, "focusedMin" | "driftMin" | "uncertainMin" | "excludedMin" | "idleMin">,
): boolean {
  if (summary.excludedMin <= 0) return false;
  if (summary.focusedMin === 0) return true;
  const attended = summary.focusedMin + summary.driftMin + summary.uncertainMin + summary.excludedMin;
  if (attended <= 0) return false;
  return summary.excludedMin >= attended * PRIVATE_TIME_SHARE;
}

/**
 * `interventions` and `responses` from the session's own intervention records
 * (DATA_MODEL §2), which are aggregate tier and are **not** purged with the raw rows.
 *
 * Every check-in that was created is counted, including one whose notification Chrome
 * refused: the badge and the panel carried it, and under-reporting a check-in the user
 * may well have seen is the same kind of untruth as over-reporting one.
 *
 * `responses` counts the answers that were actually given, so it sums to at most
 * `interventions`. A record with no response is **not** counted as "ignored": "ignored"
 * is not "no response" — someone who glanced at the badge and went back to work has
 * responded perfectly and sent nothing — and defining it is Day 20's (ALERT_SPEC §5.3).
 */
function countInterventions(
  sessionId: string,
  records: readonly InterventionRecord[],
): { interventions: number; responses: Record<string, number> } {
  const responses: Record<string, number> = {};
  let interventions = 0;
  for (const r of records) {
    // Rows of another session are ignored, exactly as the segments' are.
    if (r.sessionId !== sessionId) continue;
    interventions += 1;
    if (r.response !== undefined) responses[r.response] = (responses[r.response] ?? 0) + 1;
  }
  return { interventions, responses };
}

export function buildSessionRecord(
  state: ActiveState,
  endReason: EndReason,
  endedAt: number,
  /** The session's segments, read before the purge. Rows of other sessions are ignored. */
  segments: readonly Segment[],
  /**
   * The session's intervention records. Defaults to none, which is the honest answer
   * for a caller that has no interventions repository — safe mode, or a test about the
   * time buckets — and **not** a quiet zero for a session that had check-ins: the shell
   * reads them whenever it can (src/shell/engine/summary.ts).
   */
  interventions: readonly InterventionRecord[] = [],
): SessionRecord {
  const s = state.session;
  const end = Math.max(endedAt, s.startedAt);
  const b: Buckets = { focusedMs: 0, driftMs: 0, uncertainMs: 0, excludedMs: 0, idleMs: 0, hosts: new Map() };
  // Review M1: in session order, so each row can be clamped at the next row's start.
  // `seq` breaks a tie, which keeps the order total and the result deterministic for
  // two rows written at the same millisecond.
  const rows = segments.filter((seg) => seg.sessionId === s.id).sort((x, y) => x.start - y.start || x.seq - y.seq);
  // A row never overlaps a pause (DATA_MODEL invariant 2, D-036 C2), so an unclosed row
  // stops at the next pause as surely as it stops at the next row. `>=` because a row
  // that opens at the very millisecond the session pauses has no time in the session:
  // the auto-pause closes it at `from`, and if that close never ran the row would
  // otherwise swallow the whole absence. Without this, a row
  // whose `CloseSegment` never ran — the service worker died between persisting and
  // running it (§8) — would hand the summary minutes the session itself does not count,
  // and `focusedMin` could exceed `actualMin`.
  const pauseStarts = s.pauses.map((p) => p.from).sort((x, y) => x - y);
  for (const [i, row] of rows.entries()) {
    const next = rows[i + 1];
    // The limit for this row: the next row's start or the next pause, whichever comes
    // first, never before this row's own start and never after the session's end. For a
    // row that closed itself this changes nothing; for an unclosed row it is the
    // difference between one stretch of time and two.
    const nextPause = pauseStarts.find((from) => from >= row.start);
    const stops = [end, ...(next === undefined ? [] : [next.start]), ...(nextPause === undefined ? [] : [nextPause])];
    const limit = Math.min(end, Math.max(Math.min(...stops), row.start));
    addSegment(b, row, s.startedAt, limit);
  }
  return {
    id: s.id,
    startedAt: s.startedAt,
    endedAt: end,
    endReason,
    taskLabel: s.taskLabel,
    objective: s.objective,
    mode: s.mode,
    plannedMin: s.plannedMin,
    actualMin: minutes(elapsedMs(s, end)),
    summary: {
      focusedMin: minutes(b.focusedMs),
      uncertainMin: minutes(b.uncertainMs),
      driftMin: minutes(b.driftMs),
      idleMin: minutes(b.idleMs),
      // Unchanged (D-022): browser-closed time plus idle/lock auto-pause time.
      awayMin: minutes(state.awayMs + pausedMs(s, end, "auto_absent")),
      breakMin: minutes(pausedMs(s, end, "break")),
      excludedMin: minutes(b.excludedMs),
      driftEpisodes: state.driftEpisodes ?? 0,
      recoveries: state.recoveries ?? 0,
      // Day 15 (FR-I): from the records, like every other number here but the two
      // counters §5 names. Until this day there were no interventions to count; from
      // this day on, a zero would be a session telling someone it never interrupted
      // them when it did three times.
      ...countInterventions(s.id, interventions),
      relevantHosts: topHosts(b.hosts),
      // "All remaining recorded minutes", with no host names kept: recorded segment
      // time that was neither focused nor idle. Rounded from the sum rather than from
      // the already-rounded buckets, so it cannot drift by a minute per bucket.
      otherMinutes: minutes(b.driftMs + b.uncertainMs + b.excludedMs),
    },
  };
}
