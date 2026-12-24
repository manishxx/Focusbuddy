/**
 * Pure migration runner for the storage.local schema (DATA_MODEL §5). The
 * IndexedDB schema is migrated separately, in onupgradeneeded (shell/storage/idb.ts).
 *
 * Each step is a pure function `(old) → new`. Steps must be idempotent: a step
 * checks the shape it is given before acting, so re-running it after a crash
 * between the two backends' migrations changes nothing.
 */

import { isAbsent, signalsForAttention } from "../session/attention";

/** The storage.local schema version this build writes (meta.schemaVersion). */
export const CURRENT_SCHEMA_VERSION = 1;

/** storage.local contents keyed by storage key; absent keys are simply missing. */
export type LocalData = Readonly<Record<string, unknown>>;

export type Migration = {
  readonly from: number;
  readonly to: number;
  readonly migrate: (data: LocalData) => LocalData;
};

/** Schema 1 is the first shipped schema, so there is nothing to migrate yet. */
export const MIGRATIONS: readonly Migration[] = [];

/** The storage.local key holding the live session (DATA_MODEL §2). */
export const KEY_ACTIVE = "session.active";

/**
 * DATA_MODEL v1.7 back-fill (D-036 M4). Day 09 wrote an `ActiveState` without
 * `idleState`, `browserFocused` or `absentSince`, and Day 10 made the first two
 * required under an **unchanged** `schemaVersion`, so a running session survived the
 * update only to be read back as corrupt — the record purged and its segments with it,
 * which is exactly what reloading an unpacked build during development does.
 *
 * `attention` is the one field that held the information, so the ladder is inverted to
 * recover the signals (`signalsForAttention`), and the absence clock starts from the
 * stored `attentionSince`, which is the best evidence the old record has of when the
 * absence began. The derivation cross-check in the validator therefore stays strict:
 * this is a migration, not validator leniency.
 *
 * Pure and idempotent: a record that already carries `idleState` is returned
 * untouched, and so is the whole `LocalData` object when nothing changed, which is how
 * the caller knows not to write.
 */
export function backfillActiveState(data: LocalData): LocalData {
  const raw = data[KEY_ACTIVE];
  if (!isRecord(raw)) return data;
  if ("idleState" in raw || "browserFocused" in raw) return data;
  const attention = raw.attention;
  if (
    attention !== "ACTIVE_INPUT" &&
    attention !== "IDLE" &&
    attention !== "LOCKED" &&
    attention !== "BROWSER_UNFOCUSED"
  ) {
    // Not a recognisable v1.5 record: leave it to the validator, which purges it.
    return data;
  }
  const signals = signalsForAttention(attention);
  const next: Record<string, unknown> = { ...raw, ...signals };
  if (isAbsent(attention)) {
    const since = [raw.attentionSince, raw.lastSeenAt].find((x) => typeof x === "number" && Number.isFinite(x));
    if (since === undefined) return data;
    next.absentSince = since;
  }
  return { ...data, [KEY_ACTIVE]: next };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export type MigrationResult =
  { ok: true; data: LocalData; version: number; applied: number } | { ok: false; errors: string[] };

/**
 * Applies the steps of `list` in order from `fromVersion` up to `target`.
 * On any failure it returns only error codes, never partially migrated data.
 */
export function runMigrations(
  data: LocalData,
  fromVersion: number,
  list: readonly Migration[] = MIGRATIONS,
  target: number = CURRENT_SCHEMA_VERSION,
): MigrationResult {
  if (!Number.isInteger(fromVersion) || fromVersion < 0) return { ok: false, errors: ["E_MIGRATION_BAD_VERSION"] };
  if (fromVersion > target) return { ok: false, errors: ["E_SCHEMA_NEWER_THAN_BUILD"] };
  for (const step of list) {
    if (!Number.isInteger(step.from) || !Number.isInteger(step.to) || step.to <= step.from) {
      return { ok: false, errors: ["E_MIGRATION_BAD_STEP"] };
    }
  }
  let current = data;
  let version = fromVersion;
  let applied = 0;
  while (version < target) {
    const step = list.find((s) => s.from === version);
    if (step === undefined || step.to > target) return { ok: false, errors: ["E_MIGRATION_NO_PATH"] };
    try {
      current = step.migrate(current);
    } catch {
      return { ok: false, errors: [`E_MIGRATION_FAILED_${step.from}_${step.to}`] };
    }
    version = step.to;
    applied += 1;
  }
  return { ok: true, data: current, version, applied };
}
