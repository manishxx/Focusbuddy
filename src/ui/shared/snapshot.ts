/**
 * Reads the UiSnapshot (API_CONTRACTS §6, PANEL_SPEC §2.1) from `chrome.storage.session`.
 *
 * The panel is a reader: this module is the only way a page learns about the session, and
 * the only push channel, because UI pages register no `runtime.onMessage` listener
 * (API_CONTRACTS §1).
 *
 * The stored value is validated before use with the same discipline as the storage
 * validators: a wrong shape, a wrong `v` or an unknown key is a bug, and a bug must not
 * become a wrong claim about someone's session.
 */
import { useEffect, useState } from "react";
import type { Notice, NoticeCode, SnapshotSession, SnapshotStatus, UiSnapshot } from "../../core/session";
import { isPlainObject } from "../../core/storage/validate";
import { trySnapshot } from "../../core/storage/snapshot";
import type { Attention, Mode } from "../../core/types";

/** The `storage.session` key the service worker publishes to (API_CONTRACTS §6). */
export const SNAPSHOT_KEY = "ui.snapshot";

const SNAPSHOT_REQUIRED = ["v", "at", "session", "notices"] as const;
const SNAPSHOT_OPTIONAL = ["lastSummaryId"] as const;

const SESSION_REQUIRED = [
  "id",
  "state",
  "awaitingContinue",
  "taskLabel",
  "objective",
  "plannedMin",
  "endsAt",
  "mode",
  "attention",
  "status",
] as const;
const SESSION_OPTIONAL = ["awaySince", "nextStep", "pausedAt", "breakEndsAt", "mutedUntil", "checkIn"] as const;

const STATES: readonly SnapshotSession["state"][] = ["ACTIVE", "PAUSED", "ON_BREAK", "ENDING"];
const MODES: readonly Mode[] = ["gentle", "adaptive", "strict"];
const ATTENTIONS: readonly Attention[] = ["ACTIVE_INPUT", "IDLE", "LOCKED", "BROWSER_UNFOCUSED"];
const STATUSES: readonly SnapshotStatus[] = ["on_task", "unsure", "drift_pending", "drifted", "recovering", "excluded"];
const NOTICE_CODES: readonly NoticeCode[] = [
  "notifications_unavailable",
  "alert_channel_unavailable",
  "overlay_permission_missing",
  "overlay_unavailable_page",
  "overlay_disabled",
  "storage_error",
  "prefs_reset",
  "safe_mode",
];

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isText = (v: unknown): v is string => typeof v === "string";

/** Exactly the required keys, and no key outside required ∪ optional. */
function keysFit(o: Record<string, unknown>, required: readonly string[], optional: readonly string[]): boolean {
  const known = new Set([...required, ...optional]);
  for (const k of Object.keys(o)) if (!known.has(k)) return false;
  return required.every((k) => Object.hasOwn(o, k) && o[k] !== undefined);
}

function validNotice(v: unknown): v is Notice {
  if (!isPlainObject(v) || !keysFit(v, ["code", "at"], [])) return false;
  return NOTICE_CODES.some((c) => c === v.code) && isNum(v.at);
}

/** The waiting check-in a response may name (FR-I5). A wrong shape is no check-in. */
function validCheckIn(v: unknown): boolean {
  if (!isPlainObject(v) || !keysFit(v, ["interventionId", "level"], [])) return false;
  return isText(v.interventionId) && v.interventionId !== "" && (v.level === 1 || v.level === 2 || v.level === 3);
}

function validSession(v: unknown): v is SnapshotSession {
  if (!isPlainObject(v) || !keysFit(v, SESSION_REQUIRED, SESSION_OPTIONAL)) return false;
  if (!isText(v.id) || v.id === "" || !isText(v.taskLabel) || !isText(v.objective)) return false;
  if (typeof v.awaitingContinue !== "boolean") return false;
  if (!isNum(v.plannedMin) || !isNum(v.endsAt)) return false;
  if (!STATES.some((s) => s === v.state)) return false;
  if (!MODES.some((m) => m === v.mode)) return false;
  if (!ATTENTIONS.some((a) => a === v.attention)) return false;
  if (!STATUSES.some((s) => s === v.status)) return false;
  if (v.nextStep !== undefined && !isText(v.nextStep)) return false;
  if (v.checkIn !== undefined && !validCheckIn(v.checkIn)) return false;
  for (const k of ["awaySince", "pausedAt", "breakEndsAt", "mutedUntil"] as const)
    if (v[k] !== undefined && !isNum(v[k])) return false;
  return true;
}

/**
 * `null` when the value cannot be understood. The caller treats that as "I cannot tell",
 * never as "there is no session" (§2.1).
 */
export function parseSnapshot(value: unknown): UiSnapshot | null {
  const snap = trySnapshot(value);
  if (!snap.ok || !isPlainObject(snap.value)) return null;
  const o = snap.value;
  if (!keysFit(o, SNAPSHOT_REQUIRED, SNAPSHOT_OPTIONAL)) return null;
  if (o.v !== 1 || !isNum(o.at)) return null;
  if (!Array.isArray(o.notices) || !o.notices.every(validNotice)) return null;
  if (o.lastSummaryId !== undefined && !isText(o.lastSummaryId)) return null;
  if (o.session !== null && !validSession(o.session)) return null;
  return {
    v: 1,
    at: o.at,
    session: o.session,
    notices: o.notices,
    ...(o.lastSummaryId !== undefined && { lastSummaryId: o.lastSummaryId }),
  };
}

/**
 * `loading`: no read has completed yet. `ready` with `snapshot: null`: the key is absent,
 * so there is no session. `unavailable`: the read threw, or the stored value is malformed —
 * "there is no session" and "I cannot tell" are different sentences (§2.1).
 */
export type SnapshotState =
  { kind: "loading" } | { kind: "ready"; snapshot: UiSnapshot | null } | { kind: "unavailable" };

export function useSnapshot(): SnapshotState {
  const [state, setState] = useState<SnapshotState>({ kind: "loading" });

  useEffect(() => {
    let live = true;
    const apply = (raw: unknown): void => {
      if (!live) return;
      if (raw === undefined) {
        setState({ kind: "ready", snapshot: null });
        return;
      }
      const parsed = parseSnapshot(raw);
      setState(parsed === null ? { kind: "unavailable" } : { kind: "ready", snapshot: parsed });
    };
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>): void => {
      if (!Object.hasOwn(changes, SNAPSHOT_KEY)) return;
      apply(changes[SNAPSHOT_KEY]?.newValue);
    };

    void (async () => {
      try {
        const items: Record<string, unknown> = await chrome.storage.session.get(SNAPSHOT_KEY);
        apply(items[SNAPSHOT_KEY]);
      } catch {
        if (live) setState({ kind: "unavailable" });
      }
    })();
    chrome.storage.session.onChanged.addListener(onChanged);
    return () => {
      live = false;
      chrome.storage.session.onChanged.removeListener(onChanged);
    };
  }, []);

  return state;
}
