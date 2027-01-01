/**
 * UiSnapshot builder (API_CONTRACTS §6). `status` follows the drift phase from Day 12
 * (DRIFT_SPEC §1.1); interventions and the context label are still omitted.
 * The snapshot never carries titles or URLs.
 */
import type { ActiveState, Attention, InterventionLevel, Mode } from "../types";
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
  /**
   * D-094/D-098: the decided level was above what this build could deliver, so the
   * check-in went out at the highest rung that works and the user is told which channel
   * they had switched off. Raised by the shell, which is what knows which channels there
   * are (ALERT_SPEC §0, §3).
   *
   * Both of these name something the user can change, which is what makes them worth a
   * sentence at all. D-114 retired `alert_channel_unavailable` — "Check-in sounds aren't
   * in this version yet" — on the day the sound shipped: after Day 17 the only way the
   * sound is missing is that the user turned it off, so the old sentence could no longer
   * be raised truthfully on any path, and a code the panel renders that nothing can
   * honestly raise is the disease B-015 and D-094 are about.
   */
  | "overlay_disabled"
  | "sound_disabled"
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
  /**
   * The check-in the panel can answer (FR-I5). Present only while a check-in is waiting
   * — `status === "drifted"` — and only for the drift episode that is open now, so a
   * response can never name an intervention from an episode that is over.
   *
   * It is **not** read from `ActiveState`: `pending` is cleared the moment the delivery
   * settles (ALERT_SPEC §4.3), and the panel has to be able to answer a check-in long
   * after that, including one whose notification never appeared. The id is threaded
   * through `buildSnapshot` by the engine, exactly as `lastSummaryId` is, and survives a
   * worker restart the same way — through the published snapshot (ALERT_SPEC has no rule
   * for this; see the D15-B2 report).
   */
  checkIn?: { interventionId: string; level: InterventionLevel };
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
  /** The last check-in the shell attempted, shown while its own episode is still open. */
  lastIntervention?: { interventionId: string; episodeId: string; level: InterventionLevel },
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
    ...(lastIntervention !== undefined &&
      statusOf(state) === "drifted" &&
      lastIntervention.episodeId === state.drift.episodeId && {
        checkIn: { interventionId: lastIntervention.interventionId, level: lastIntervention.level },
      }),
  };
  return { ...base, session };
}

/** Snapshot content without `at`, for "publish only when content changes" (§6). */
export function snapshotKey(s: UiSnapshot): string {
  return JSON.stringify({ ...s, at: 0 });
}
