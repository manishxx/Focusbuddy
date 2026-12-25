/**
 * Inputs, effects and results of the session reducer (ARCHITECTURE §4, §5.1.1).
 * Effects are plain data: the shell's effect runner turns them into chrome calls.
 */
import type { MessageKey } from "../messages";
import type { Classification, Observation } from "../observation/types";
import type { ActiveState, EndReason, IdleStateName, Mode, Segment } from "../types";

/** Error codes from API_CONTRACTS §1 (plus the two the Day 07 brief names, see the report). */
export type ErrorCode =
  | "invalid_message"
  | "unknown_type"
  | "forbidden_sender"
  | "invalid_state"
  | "not_found"
  | "permission_missing"
  | "storage_error"
  | "internal"
  | "invalid_argument"
  | "not_implemented";

/** API_CONTRACTS §3 `session.start` payload. Mode falls back to prefs.defaultMode. */
export type SessionDraft = {
  taskLabel: string;
  objective: string;
  nextStep?: string;
  allowedHosts: string[];
  keywords: string[];
  plannedMin: number;
  mode?: Mode;
};

export type SessionCommandType =
  | "session.start"
  | "session.pause"
  | "session.resume"
  | "session.continue"
  | "session.extend"
  | "session.stop"
  | "session.updateNote"
  | "break.start"
  | "break.end"
  | "break.extend";

export const SESSION_COMMAND_TYPES: readonly SessionCommandType[] = [
  "session.start",
  "session.pause",
  "session.resume",
  "session.continue",
  "session.extend",
  "session.stop",
  "session.updateNote",
  "break.start",
  "break.end",
  "break.extend",
];

/** The payload is untrusted; the reducer validates it per type. */
export type SessionCommand = { type: SessionCommandType; payload: unknown };

export type { IdleStateName } from "../types";

export type SessionInput =
  | {
      kind: "command";
      command: SessionCommand;
      /**
       * The two raw attention signals, read by the engine for `session.start` only
       * (ATTENTION_SPEC §2.1, D-035). Absent (or a failed read) = the defaults.
       */
      signals?: { idleState?: IdleStateName; browserFocused?: boolean };
    }
  | { kind: "alarm"; name: string }
  | { kind: "idle"; state: IdleStateName; at: number }
  /**
   * Browser focus changed (ARCHITECTURE §5.1.1 `FocusChanged`, ATTENTION_SPEC §3).
   * `at` is the **debounced** moment: losing focus is held for 2 s in the shell.
   */
  | { kind: "focus"; focused: boolean; at: number }
  | { kind: "tick" }
  /** One context change of the focused window's active tab (OBSERVATION_SPEC §3.3). */
  | { kind: "observation"; obs: Observation }
  /** Reconciliation (§4, §5.1.1). */
  | StartupInput;

/**
 * `corrupt`: session.active exists but is invalid. The engine reads the notification
 * state for the reducer: `startShown` (is fb.start.<id> showing? undefined = unknown,
 * treated as shown) and `shownNotificationIds` (every notification currently shown).
 */
export type StartupInput = {
  kind: "startup";
  corrupt?: boolean;
  /** Storage is in safe mode (DATA_MODEL §5): monitoring is disabled, any session is ended. */
  safeMode?: boolean;
  startShown?: boolean;
  shownNotificationIds?: readonly string[];
  /**
   * Startup reconciliation re-reads both raw signals (ATTENTION_SPEC §2.1): the engine
   * fills these from `chrome.idle.queryState(idleThresholdSec)` and
   * `chrome.windows.getLastFocused().focused`. Absent = unknown, keep what is stored.
   */
  idleState?: IdleStateName;
  browserFocused?: boolean;
};

export type ReduceContext = {
  now: number;
  privateNotifications: boolean;
  defaultMode: Mode;
  /**
   * The drift thresholds from preferences (DRIFT_SPEC §3): `driftThresholdSec`
   * (60–600, default 90) and `recoveryThresholdSec` (10–120, default 20). They are
   * read per evaluation, like every other preference the reducer uses, so a change
   * takes effect at the next event without touching the stored session.
   *
   * DRIFT_SPEC calls the second one `recoverySec`; the preference's real name is
   * `recoveryThresholdSec` (DATA_MODEL §2), which is what both of these follow.
   */
  driftThresholdSec: number;
  recoveryThresholdSec: number;
  /** Random id source; must match ^[A-Za-z0-9_-]{1,64}$ (DATA_MODEL §8.1). */
  newId: () => string;
  /**
   * Relevance classifier (ARCHITECTURE §5.3, CLASSIFIER_SPEC §3). Pure: no clock, no
   * storage. The shell closes over the `TopicContext` it built for this service-worker
   * evaluation, so this port keeps its two-argument shape.
   *
   * The second argument is the whole `ActiveState`, not `state.session`: step 4 reads
   * `sessionOverrides`, which lives on `ActiveState`, so the step cannot be reached with
   * the `ActiveSession` the spec named (reported to the architect).
   */
  classify: (obs: Observation, state: ActiveState) => Classification;
  /**
   * The segment cap the repository was opened with (invariant 6). Defaults to
   * `SEGMENT_CAP`; the reducer stops incrementing `segSeq` at `cap - 1` so that
   * `current.segmentSeq` keeps naming the row the repository will touch at the cap
   * (D-032 / review C1). Tests open storage with a small cap and pass the same value.
   */
  segmentCap?: number;
};

/** A message-bank placeholder value. Clock times and durations are formatted by the shell. */
export type FxVar = string | number | { kind: "clock"; at: number } | { kind: "duration"; ms: number };
export type FxVars = Readonly<Record<string, FxVar>>;

export type AlarmName = "fb.tick" | "fb.sessionEnd" | "fb.breakEnd" | "fb.breakPrompt" | "fb.stalePause";

export type Effect =
  | { type: "ScheduleAlarm"; name: AlarmName; when?: number; periodMin?: number }
  | { type: "ClearAlarm"; name: AlarmName }
  | {
      type: "ShowNotification";
      id: string;
      titleKey: MessageKey;
      bodyKey: MessageKey;
      vars: FxVars;
      generic: boolean;
    }
  | { type: "ClearNotification"; id: string }
  | { type: "SetBadge"; text: string; color?: string }
  | { type: "SetActionTitle"; key: MessageKey; vars: FxVars }
  | { type: "PublishSnapshot" }
  | { type: "BuildSummaryAndPurgeRaw"; sessionId: string; endReason: EndReason; endedAt: number }
  /**
   * RECOVERING → ON_TASK (DRIFT_SPEC §4, FR-R1, AC-07). It carries the session and
   * the episode and **no text**: the shell assembles that in the order FR-R1 fixes —
   * the next-step note, then the last RELEVANT tab's **live** title read with
   * `tabs.get` at that moment and never stored (D-028), then the objective.
   */
  | { type: "ShowRecovery"; sessionId: string; episodeId: string }
  | { type: "AppendSegment"; segment: Segment }
  /**
   * Sets `end` on a segment that is already stored (D-031). `append` deliberately never
   * overwrites an existing `[sessionId, seq]` (Day 06 review F7), so closing a segment
   * is its own effect rather than a second append of the same seq.
   */
  | { type: "CloseSegment"; sessionId: string; seq: number; end: number }
  /** A diagnostic code (error codes only, ARCHITECTURE §10). */
  | { type: "Diag"; code: string };

export type ReduceResult = {
  state: ActiveState | null;
  effects: Effect[];
  error?: ErrorCode;
  /** Reply data for commands (e.g. `{sessionId}`, or `{activeSessionId}` with invalid_state). */
  data?: Readonly<Record<string, unknown>>;
};
