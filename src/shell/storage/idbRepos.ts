/**
 * Repositories over IndexedDB `fb` (DATA_MODEL §7, §8). Writes are validated
 * strictly; rows read back are validated too, and invalid rows are skipped and
 * counted in diag (never returned, never thrown to the UI).
 */
import { SEGMENT_CAP } from "../../core/storage/limits";
import {
  isPlainObject,
  validateInterventionRecord,
  validateSegment,
  validateSessionRecord,
} from "../../core/storage/validate";
import type { InterventionRecord, Segment, SessionRecord } from "../../core/types";
import {
  INDEX_BY_ENDED_AT,
  INDEX_BY_ENDED_AT_ID,
  INDEX_BY_SESSION,
  type KeyRangeApi,
  runTx,
  STORE_INTERVENTIONS,
  STORE_SEGMENTS,
  STORE_SESSIONS,
} from "./idb";
import type { InvalidSink, WriteResult } from "./kvRepos";

/** Invariant 6 (re-exported: the constant itself lives in `src/core`, D-032). */
export { SEGMENT_CAP };
export const SESSION_LIST_MAX = 50;

export type IdbRepoDeps = { db: IDBDatabase; keyRange: KeyRangeApi; onInvalid: InvalidSink };

const sessionSegments = (keyRange: KeyRangeApi, sessionId: string): IDBKeyRange =>
  keyRange.bound([sessionId, 0], [sessionId, Number.POSITIVE_INFINITY]);

// ---- segments (raw tier) ----

export type AppendOutcome = "appended" | "extended" | "dropped" | "duplicate";

/**
 * The result of a seq-aware close (D-032 / review C1):
 * - `"closed"`         — the named row was open and now carries `end`.
 * - `"already_closed"` — the named row is the last one and already has an `end`;
 *                        a crash replay looks exactly like this, so it is success.
 * - `"stale"`          — the session's last row is **not** the named `seq` (or there
 *                        is none). Effects were lost between persist and run, and
 *                        closing "whatever is last" would credit one host's minutes
 *                        to another: refuse, and let the caller record
 *                        `E_FX_SEGMENT_STALE`.
 * - `"refused"`        — the named row is last and open, but `end` is unusable
 *                        (not finite, negative, or before the row's `start`), or the
 *                        row itself fails validation. A real write fault.
 */
export type CloseOutcome = "closed" | "already_closed" | "stale" | "refused";

export interface SegmentsRepo {
  /** At the cap, extends the last segment's end instead of inserting (invariant 6). */
  append(segment: unknown): Promise<WriteResult & { outcome?: AppendOutcome }>;
  /**
   * Sets `end` on the session's last segment, but **only when that row's `seq` is the
   * one named** (OBSERVATION_SPEC §3.3). Closing by "whatever is last" let a crash
   * between persist and effects close the wrong row.
   */
  closeSegment(sessionId: string, seq: number, end: number): Promise<CloseOutcome>;
  listForSession(sessionId: string): Promise<Segment[]>;
  deleteForSession(sessionId: string): Promise<void>;
  clearAll(): Promise<void>;
  count(sessionId: string): Promise<number>;
}

export function segmentsRepo(deps: IdbRepoDeps, cap: number = SEGMENT_CAP): SegmentsRepo {
  const { db, keyRange, onInvalid } = deps;
  return {
    async append(segment) {
      const r = validateSegment(segment);
      if (!r.ok) return r;
      const seg = r.value;
      let invalid = 0;
      const outcome = await runTx(db, STORE_SEGMENTS, "readwrite", (tx) => {
        const store = tx.objectStore(STORE_SEGMENTS);
        const range = sessionSegments(keyRange, seg.sessionId);
        let result: AppendOutcome = "appended";
        // Review F7: never overwrite an existing [sessionId, seq].
        const insert = (): void => {
          const addReq = store.add(seg);
          addReq.onerror = (event) => {
            if (addReq.error?.name !== "ConstraintError") return; // other errors abort the transaction
            event.preventDefault();
            result = "duplicate";
          };
        };
        const existsReq = store.getKey([seg.sessionId, seg.seq]);
        existsReq.onsuccess = () => {
          if (existsReq.result !== undefined) {
            // Review F7: an existing [sessionId, seq] is never overwritten, at the cap
            // or below it. At the cap the reducer therefore sends no append at all for
            // the row it is holding (OBSERVATION_SPEC §3.3, D-032).
            result = "duplicate";
            return;
          }
          const countReq = store.count(range);
          countReq.onsuccess = () => {
            if (countReq.result < cap) {
              insert();
              return;
            }
            const cursorReq = store.openCursor(range, "prev");
            cursorReq.onsuccess = () => {
              const cursor = cursorReq.result;
              if (cursor === null) {
                insert();
                return;
              }
              const last = validateSegment(cursor.value);
              if (!last.ok) {
                invalid += 1;
                result = "dropped";
                return;
              }
              const extended: Segment = { ...last.value };
              if (seg.end === undefined) delete extended.end;
              else extended.end = Math.max(extended.end ?? seg.end, seg.end);
              cursor.update(extended);
              result = "extended";
            };
          };
        };
        return () => result;
      });
      await onInvalid("E_INVALID_SEGMENT_ROW", invalid);
      if (outcome === "duplicate") return { ok: false, errors: ["segment:duplicate_seq"] };
      return { ok: true, outcome };
    },

    async closeSegment(sessionId, seq, end) {
      if (!Number.isInteger(seq) || seq < 0) return "stale";
      let invalid = 0;
      const outcome = await runTx(db, STORE_SEGMENTS, "readwrite", (tx) => {
        let result: CloseOutcome = "stale";
        const cursorReq = tx.objectStore(STORE_SEGMENTS).openCursor(sessionSegments(keyRange, sessionId), "prev");
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor === null) return; // no rows at all: the append was lost
          const last = validateSegment(cursor.value);
          if (!last.ok) {
            invalid += 1;
            result = "refused";
            return;
          }
          // The guard that review C1 asked for: only the named row may be closed.
          if (last.value.seq !== seq) return; // "stale": effects were lost
          if (last.value.end !== undefined) {
            result = "already_closed"; // idempotent: a crash replay lands here
            return;
          }
          if (!Number.isFinite(end) || end < 0 || end < last.value.start) {
            result = "refused";
            return;
          }
          cursor.update({ ...last.value, end });
          result = "closed";
        };
        return () => result;
      });
      await onInvalid("E_INVALID_SEGMENT_ROW", invalid);
      return outcome;
    },

    async listForSession(sessionId) {
      const rows = await runTx(db, STORE_SEGMENTS, "readonly", (tx) => {
        const req = tx.objectStore(STORE_SEGMENTS).getAll(sessionSegments(keyRange, sessionId));
        return (): unknown[] => req.result;
      });
      return keepValid(rows, validateSegment, onInvalid, "E_INVALID_SEGMENT_ROW");
    },

    deleteForSession: (sessionId) =>
      runTx(db, STORE_SEGMENTS, "readwrite", (tx) => {
        tx.objectStore(STORE_SEGMENTS).delete(sessionSegments(keyRange, sessionId));
        return () => undefined;
      }),

    clearAll: () =>
      runTx(db, STORE_SEGMENTS, "readwrite", (tx) => {
        tx.objectStore(STORE_SEGMENTS).clear();
        return () => undefined;
      }),

    count: (sessionId) =>
      runTx(db, STORE_SEGMENTS, "readonly", (tx) => {
        const req = tx.objectStore(STORE_SEGMENTS).count(sessionSegments(keyRange, sessionId));
        return () => req.result;
      }),
  };
}

async function keepValid<T>(
  rows: readonly unknown[],
  validate: (v: unknown) => { ok: true; value: T } | { ok: false; errors: string[] },
  onInvalid: InvalidSink,
  code: string,
): Promise<T[]> {
  const out: T[] = [];
  let invalid = 0;
  for (const row of rows) {
    const r = validate(row);
    if (r.ok) out.push(r.value);
    else invalid += 1;
  }
  await onInvalid(code, invalid);
  return out;
}

// ---- interventions (aggregate tier) ----

export interface InterventionsRepo {
  put(record: unknown): Promise<WriteResult>;
  listForSession(sessionId: string): Promise<InterventionRecord[]>;
  deleteForSession(sessionId: string): Promise<void>;
}

/** Deletes every intervention of `sessionId` inside an open transaction. */
function deleteInterventionsIn(tx: IDBTransaction, sessionId: string): void {
  const store = tx.objectStore(STORE_INTERVENTIONS);
  const keysReq = store.index(INDEX_BY_SESSION).getAllKeys(sessionId);
  keysReq.onsuccess = () => {
    for (const key of keysReq.result) store.delete(key);
  };
}

export function interventionsRepo(deps: IdbRepoDeps): InterventionsRepo {
  const { db, onInvalid } = deps;
  return {
    async put(record) {
      const r = validateInterventionRecord(record);
      if (!r.ok) return r;
      await runTx(db, STORE_INTERVENTIONS, "readwrite", (tx) => {
        tx.objectStore(STORE_INTERVENTIONS).put(r.value);
        return () => undefined;
      });
      return { ok: true };
    },
    async listForSession(sessionId) {
      const rows = await runTx(db, STORE_INTERVENTIONS, "readonly", (tx) => {
        const req = tx.objectStore(STORE_INTERVENTIONS).index(INDEX_BY_SESSION).getAll(sessionId);
        return (): unknown[] => req.result;
      });
      return keepValid(rows, validateInterventionRecord, onInvalid, "E_INVALID_INTERVENTION_ROW");
    },
    deleteForSession: (sessionId) =>
      runTx(db, STORE_INTERVENTIONS, "readwrite", (tx) => {
        deleteInterventionsIn(tx, sessionId);
        return () => undefined;
      }),
  };
}

// ---- sessions (aggregate tier) ----

export type PruneResult = { sessions: number; orphanInterventions: number; invalidSessions: number };

export interface SessionsRepo {
  put(record: unknown): Promise<WriteResult>;
  /** null when absent or invalid. */
  get(id: string): Promise<SessionRecord | null>;
  /**
   * Newest first by [endedAt, id]; `before` is the last record of the previous page
   * (exclusive), so equal endedAt values never skip or repeat a row; limit 1–50.
   */
  list(options?: { limit?: number; before?: { endedAt: number; id: string } }): Promise<SessionRecord[]>;
  /** Deletes the session and its interventions in one transaction. */
  delete(id: string): Promise<void>;
  /**
   * Deletes sessions with endedAt < cut-off and their interventions, in one
   * transaction. A cut-off of +Infinity (retention 0) clears both stores. Also
   * deletes orphaned interventions (no session record) created before the cut-off.
   */
  pruneOlderThan(cut: number): Promise<PruneResult>;
}

export function sessionsRepo(deps: IdbRepoDeps): SessionsRepo {
  const { db, keyRange, onInvalid } = deps;
  const both = [STORE_SESSIONS, STORE_INTERVENTIONS];
  return {
    async put(record) {
      const r = validateSessionRecord(record);
      if (!r.ok) return r;
      await runTx(db, STORE_SESSIONS, "readwrite", (tx) => {
        tx.objectStore(STORE_SESSIONS).put(r.value);
        return () => undefined;
      });
      return { ok: true };
    },

    async get(id) {
      const row = await runTx(db, STORE_SESSIONS, "readonly", (tx) => {
        const req = tx.objectStore(STORE_SESSIONS).get(id);
        return (): unknown => req.result;
      });
      if (row === undefined) return null;
      const r = validateSessionRecord(row);
      if (r.ok) return r.value;
      await onInvalid("E_INVALID_SESSION_ROW", 1);
      return null;
    },

    async list(options = {}) {
      const requested = options.limit ?? SESSION_LIST_MAX;
      const limit = Number.isInteger(requested) ? Math.min(Math.max(requested, 1), SESSION_LIST_MAX) : SESSION_LIST_MAX;
      const before = options.before;
      let invalid = 0;
      const out = await runTx(db, STORE_SESSIONS, "readonly", (tx) => {
        const found: SessionRecord[] = [];
        const range =
          before !== undefined && Number.isFinite(before.endedAt) && typeof before.id === "string"
            ? keyRange.upperBound([before.endedAt, before.id], true)
            : null;
        const cursorReq = tx.objectStore(STORE_SESSIONS).index(INDEX_BY_ENDED_AT_ID).openCursor(range, "prev");
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor === null) return;
          const r = validateSessionRecord(cursor.value);
          if (r.ok) found.push(r.value);
          else invalid += 1;
          if (found.length < limit) cursor.continue();
        };
        return () => found;
      });
      await onInvalid("E_INVALID_SESSION_ROW", invalid);
      return out;
    },

    delete: (id) =>
      runTx(db, both, "readwrite", (tx) => {
        tx.objectStore(STORE_SESSIONS).delete(id);
        deleteInterventionsIn(tx, id);
        return () => undefined;
      }),

    pruneOlderThan: async (cut) => {
      const pruned = await runTx(db, both, "readwrite", (tx) => {
        const sessions = tx.objectStore(STORE_SESSIONS);
        const interventions = tx.objectStore(STORE_INTERVENTIONS);
        const result: PruneResult = { sessions: 0, orphanInterventions: 0, invalidSessions: 0 };
        if (cut === Number.POSITIVE_INFINITY) {
          // retentionDays = 0: keep nothing, including rows the index can't see.
          const countReq = sessions.count();
          countReq.onsuccess = () => {
            result.sessions = countReq.result;
          };
          sessions.clear();
          interventions.clear();
          return () => result;
        }
        if (Number.isNaN(cut)) return () => result;
        // Interventions whose session never got a record (ended without a summary).
        // Runs after the expired sessions and their interventions are deleted.
        const scanOrphans = (): void => {
          const orphanReq = interventions.openCursor();
          orphanReq.onsuccess = () => {
            const cursor = orphanReq.result;
            if (cursor === null) return;
            const row: unknown = cursor.value;
            const sessionId = isPlainObject(row) ? row.sessionId : undefined;
            const createdAt = isPlainObject(row) ? row.createdAt : undefined;
            if (typeof sessionId !== "string" || typeof createdAt !== "number" || !(createdAt < cut)) {
              cursor.continue();
              return;
            }
            const existsReq = sessions.getKey(sessionId);
            existsReq.onsuccess = () => {
              if (existsReq.result === undefined) {
                cursor.delete();
                result.orphanInterventions += 1;
              }
              cursor.continue();
            };
          };
        };
        // Review F5: rows that fail validation (the index may not even see them) are
        // deleted with their interventions. Runs after the expired-session pass.
        const scanInvalid = (): void => {
          const allReq = sessions.openCursor();
          allReq.onsuccess = () => {
            const cursor = allReq.result;
            if (cursor === null) {
              scanOrphans();
              return;
            }
            if (!validateSessionRecord(cursor.value).ok) {
              const key = cursor.primaryKey;
              if (typeof key === "string") deleteInterventionsIn(tx, key);
              cursor.delete();
              result.invalidSessions += 1;
            }
            cursor.continue();
          };
        };
        const cursorReq = sessions.index(INDEX_BY_ENDED_AT).openCursor(keyRange.upperBound(cut, true));
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor === null) {
            scanInvalid();
            return;
          }
          const key = cursor.primaryKey;
          if (typeof key === "string") deleteInterventionsIn(tx, key);
          cursor.delete();
          result.sessions += 1;
          cursor.continue();
        };
        return () => result;
      });
      await onInvalid("E_SESSION_ROW_INVALID", pruned.invalidSessions);
      return pruned;
    },
  };
}
