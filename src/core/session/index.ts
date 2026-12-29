/** Session state machine (ARCHITECTURE §5.1, §5.1.1): pure reducer, time math, snapshot, summary. */
export { reduceSession, ALARM_SLACK_MS, START_REPEAT_WINDOW_MS } from "./reducer";
export {
  DEFAULT_SIGNALS,
  deriveAttention,
  detectionIntervalSec,
  MIN_DETECTION_INTERVAL_SEC,
  withSignals,
} from "./attention";
export type { AttentionSignals } from "./attention";
export { buildSnapshot, snapshotKey, statusOf } from "./snapshot";
export type { Notice, NoticeCode, SnapshotSession, SnapshotStatus, UiSnapshot } from "./snapshot";
export { closeDrift, contextKind, evaluateDrift, onTaskDrift } from "./drift";
export type { ContextKind, DriftContext, DriftResult, DriftState, DriftThresholds } from "./drift";
export { buildSessionRecord, mostlyPrivate, PRIVATE_TIME_SHARE, RELEVANT_HOSTS_MAX } from "./summary";
export {
  elapsedMs,
  endsAt,
  formatDuration,
  MINUTE_MS,
  remainingMs,
  totalMs,
  openPause,
  naturalEndAt,
  pausedMs,
} from "./time";
export { ALARM_NAMES, BADGE_COLORS, alarmsFor, notificationIds, presentation } from "./present";
export { SESSION_COMMAND_TYPES } from "./types";
export type {
  AlarmName,
  Effect,
  ErrorCode,
  FxVar,
  FxVars,
  IdleStateName,
  ReduceContext,
  ReduceResult,
  SessionCommand,
  SessionCommandType,
  SessionDraft,
  SessionInput,
  StartupInput,
} from "./types";
