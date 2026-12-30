/**
 * UiSnapshot builder (API_CONTRACTS §6). `status` follows the drift phase from Day 12
 * (DRIFT_SPEC §1.1); interventions and the context label are still omitted.
 * The snapshot never carries titles or URLs.
 */
import type { ActiveState, Attention, Mode } from "../types";
import { endsAt, openPause } from "./time";

export type SnapshotStatus = "on_task" | "unsure" | "drift_pending" | "drifted" | "recovering" | "excluded";

/**
 * The panel's status line (UX_GUIDELINES §2, `status.*` in the message bank). The
 * drift phase comes first because it is a property of the session rather than of the
 * tab in front, and because until the policy engine exists (Day 15) the panel and the
 * badge are the *only* visible consequence of DRIFTED (DRIFT_SPEC §1.1).
 */
export function statusOf(state: ActiveState): SnapshotStatus {
  switch (state.drift.phase) {
    case "DRIFT_PENDING":
      return "drift_pending";
    case "DRIFTED":
      return "drifted";
    case "RECOVERING":
      return "recovering";
    default:
      break;
  }
  if (state.current?.class === "EXCLUDED") return "excluded";
  if (state.current?.class === "UNCERTAIN") return "unsure";
  return "on_task";
}

export type NoticeCode =
  | "notifications_unavailable"
  | "overlay_permission_missing"
  | "overlay_unavailable_page"
  | "storage_error"
  | "prefs_reset"
  | "safe_mode";

export type Notice = { code: NoticeCode; at: number };

export type SnapshotSession = {
  id: string;
  state: "ACTIVE" | "PAUSED" | "ON_BREAK" | "ENDING";
  awaitingContinue: boolean;
  awaySince?: number;
  taskLabel: string;
  objective: string;
  nextStep?: string;
  plannedMin: number;
  endsAt: number;
  pausedAt?: number;
  breakEndsAt?: number;
  mode: Mode;
  attention: Attention;
  status: SnapshotStatus;
  mutedUntil?: number;
};

export type UiSnapshot = {
  v: 1;
  at: number;
  session: null | SnapshotSession;
  notices: Notice[];
  lastSummaryId?: string;
};

/**
 * `session` is null with no state and for ENDING: the summary is built in the same
 * input, so by the time pages see the snapshot the session has ended (§5.1.1 ENDING row).
 */
export function buildSnapshot(
  state: ActiveState | null,
  notices: readonly Notice[],
  lastSummaryId: string | undefined,
  at: number,
): UiSnapshot {
  const base = {
    v: 1 as const,
    at,
    notices: notices.map((n) => ({ code: n.code, at: n.at })),
    ...(lastSummaryId !== undefined && { lastSummaryId }),
  };
  if (state === null || state.session.state === "ENDING") return { ...base, session: null };
  const s = state.session;
  const open = openPause(s);
  const session: SnapshotSession = {
    id: s.id,
    state: s.state,
    awaitingContinue: s.awaitingContinue === true,
    taskLabel: s.taskLabel,
    objective: s.objective,
    plannedMin: s.plannedMin,
    endsAt: endsAt(s, at),
    mode: s.mode,
    attention: state.attention,
    status: statusOf(state),
    ...(s.awaySince !== undefined && { awaySince: s.awaySince }),
    ...(s.nextStep !== undefined && { nextStep: s.nextStep }),
    // D-055: `pausedAt` marks the moment the session clock stopped, and a break stops it
    // exactly as a pause does, so it is emitted for ON_BREAK too. With `endsAt` frozen on
    // the same open pause, `endsAt − pausedAt` is the frozen remainder in both states, by
    // one rule, from two fields of one snapshot and no clock. `breakEndsAt` below is a
    // different fact — when the *break* is over — and is left exactly as it was.
    ...(open !== undefined && (s.state === "PAUSED" || s.state === "ON_BREAK") && { pausedAt: open.from }),
    ...(s.state === "ON_BREAK" && s.breakEndsAt !== undefined && { breakEndsAt: s.breakEndsAt }),
    ...(state.policy.mutedUntil !== undefined && { mutedUntil: state.policy.mutedUntil }),
  };
  return { ...base, session };
}

/** Snapshot content without `at`, for "publish only when content changes" (§6). */
export function snapshotKey(s: UiSnapshot): string {
  return JSON.stringify({ ...s, at: 0 });
}
