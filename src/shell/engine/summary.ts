/**
 * BuildSummaryAndPurgeRaw (DATA_MODEL §4, ARCHITECTURE §5.1.1 ENDING row).
 * Idempotent for crash recovery: an existing SessionRecord is never rebuilt, raw
 * rows (segments) are deleted if present, session.active is removed. Interventions
 * are aggregate data and stay with their SessionRecord (D-022, DATA_MODEL §1). Steps run in order; a
 * failure stops the run and leaves session.active in ENDING, so the next start
 * finishes it. Safe mode (no IndexedDB): no summary is possible, so the session
 * is closed without one (session.active removed; the start-up raw purge clears
 * segments once no valid session.active exists).
 */
import { buildSessionRecord } from "../../core/session";
import type { NoticeCode } from "../../core/session/snapshot";
import type { ActiveState, EndReason } from "../../core/types";
import { errorCode } from "../storage/idb";
import type { InterventionsRepo, SegmentsRepo, SessionsRepo } from "../storage/idbRepos";
import type { ActiveRepo } from "../storage/kvRepos";
import { STORAGE_DELETED } from "../storage/kvLock";

export type SummaryRepos = {
  active: ActiveRepo;
  sessions: SessionsRepo | null;
  segments: SegmentsRepo | null;
  /** Day 15: the check-ins this session delivered, counted into the summary (FR-I7). */
  interventions?: InterventionsRepo | null;
};

export type SummaryOutcome = {
  /** Set when a SessionRecord for the session exists afterwards. */
  summaryId?: string;
  /** Diag codes (error codes only). */
  codes: string[];
  /**
   * Notices for the caller to raise (D-082c). A diag code records a gap for whoever
   * reads the diag; a notice is the only thing in this product that tells the **user**
   * the summary they are looking at is missing a part of itself.
   */
  notices: NoticeCode[];
  /** True when every step completed (session.active removed). */
  done: boolean;
};

export async function buildSummaryAndPurgeRaw(
  state: ActiveState | null,
  effect: { sessionId: string; endReason: EndReason; endedAt: number },
  repos: SummaryRepos,
): Promise<SummaryOutcome> {
  const codes: string[] = [];
  const notices: NoticeCode[] = [];
  const id = effect.sessionId;
  let step = "E_SUMMARY_READ";
  try {
    if (repos.sessions === null) {
      codes.push("E_SUMMARY_SAFE_MODE");
      step = "E_SUMMARY_ACTIVE_REMOVE";
      await repos.active.remove();
      return { codes, notices, done: true };
    }
    let summaryId: string | undefined;
    const existing = await repos.sessions.get(id);
    if (existing !== null) summaryId = id;
    else if (state !== null && state.session.id === id) {
      // DRIFT_SPEC §6: the summary is built from the segments, so they are read here,
      // **before** the purge below. The reducer has already closed the open row at
      // `endedAt` (its CloseSegment effect runs before this one), so the final stretch
      // of the session is in the rows this reads.
      step = "E_SUMMARY_READ_SEGMENTS";
      const segments = repos.segments === null ? [] : await repos.segments.listForSession(id);
      // Aggregate tier: these are not purged below, and they stay with the SessionRecord
      // (D-022, DATA_MODEL §1). A failed read must not silently report "no check-ins".
      //
      // D-082c: returning `[]` under that comment *was* the silent report. There is
      // nothing else to put in the record — the check-ins cannot be read, so the count
      // can only be the ones that were — but the gap is no longer invisible: a
      // `storage_error` notice goes to the panel beside the summary, so the zero the user
      // sees is accompanied by the reason it may be wrong. The rest of the summary is
      // true and is still written; dropping it would lose that truth as well.
      step = "E_SUMMARY_READ_INTERVENTIONS";
      const interventions = await (repos.interventions ?? null)?.listForSession(id).catch(() => {
        codes.push("E_SUMMARY_INTERVENTIONS");
        notices.push("storage_error");
        return [];
      });
      step = "E_SUMMARY_WRITE";
      const written = await repos.sessions.put(
        buildSessionRecord(state, effect.endReason, effect.endedAt, segments, interventions ?? []),
      );
      if (written.ok) summaryId = id;
      else codes.push("E_SUMMARY_INVALID");
    } else codes.push("E_SUMMARY_NO_STATE");
    step = "E_SUMMARY_PURGE";
    await repos.segments?.deleteForSession(id);
    step = "E_SUMMARY_ACTIVE_REMOVE";
    await repos.active.remove();
    return { ...(summaryId !== undefined && { summaryId }), codes, notices, done: true };
  } catch (error) {
    // "Data was deleted" (DATA_MODEL §8.1) is not a failure worth a diag entry.
    if (errorCode(error, "") !== STORAGE_DELETED) codes.push(errorCode(error, step));
    return { codes, notices, done: false };
  }
}
