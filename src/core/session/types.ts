/**
 * Inputs, effects and results of the session reducer (ARCHITECTURE §4, §5.1.1).
 * Effects are plain data: the shell's effect runner turns them into chrome calls.
 */
import type { MessageKey } from "../messages";
import type { AlertDecision } from "../policy";
import type { NoticeCode } from "./snapshot";
import type { Classification, Observation } from "../observation/types";
import type {
  ActiveState,
  DeliveryChannel,
  EndReason,
  IdleStateName,
  InterventionLevel,
  InterventionRecord,
  Mode,
  Segment,
} from "../types";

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
  | "break.extend"
  /**
   * Day 15 (FR-I11, BR-7). `mute.set` is in API_CONTRACTS §3 beside the session
   * commands rather than among them, and it is routed as one of them because what it
   * changes — `policy.mutedUntil`, and with `alsoPause` the session state too — is
   * reducer state. The composite is one reducer pass, so a mute that pauses can never
   * be half applied.
   */
  | "mute.set";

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
  "mute.set",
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
  /**
   * The outcome of a `DeliverAlert` effect (ALERT_SPEC §4.3). The delivery is persisted
   * before it is performed, so the counters move on the way **back**: this is the input
   * that settles `pending`. `shown` moves them, `failed` moves none of them and raises
   * the `notifications_unavailable` notice. An id that names no open `pending` is a
   * stale outcome (the worker restarted, D-069 already cleared it) and changes nothing.
   */
  | {
      kind: "confirm";
      interventionId: string;
      outcome: ConfirmOutcome;
      /**
       * D-093: the channels **above level 1** that actually carried this check-in, as the
       * shell observed them. `outcome` says what happened to the notification, which is
       * all the reducer can know; `overlay` and `sound` are attempted by the shell after
       * the decision and only the shell can say whether they ran.
       *
       * It is a list and not a fourth `ConfirmOutcome`, and not a full `channels` array
       * either. The reasoning is in `interventionRecord`.
       */
      extraVia?: readonly DeliveryChannel[];
    }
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
  /**
   * The intervention policy (ALERT_SPEC §2), with preferences closed over by the shell.
   *
   * **Optional, and absent means no check-in is ever delivered** — Day 12's behaviour,
   * which is the only safe default for a decision this shell performs. It is optional
   * so that every evaluation path that existed before Day 15 can still be exercised
   * without one; `createEngine` requires it, so the product cannot lose its alerts by
   * forgetting to wire it (that is the Day 14 failure mode, in this exact shape).
   */
  decideAlert?: AlertPolicy;
};

/** A message-bank placeholder value. Clock times and durations are formatted by the shell. */
export type FxVar = string | number | { kind: "clock"; at: number } | { kind: "duration"; ms: number };
export type FxVars = Readonly<Record<string, FxVar>>;

export type ConfirmOutcome = "shown" | "failed";

/**
 * The policy as the reducer sees it (ALERT_SPEC §2): preferences, the deliverable
 * ceiling and the id source are already closed over by the shell, exactly as `classify`
 * is, so the pure reducer still takes no preferences object and keeps one port shape.
 * The decision type itself is the policy module's — there is one declaration of it.
 */
export type AlertPolicy = (state: ActiveState, now: number) => AlertDecision;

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
  /**
   * One check-in (ALERT_SPEC §3, §4.3, FR-I5). The state that owns it — `pending` — is
   * already persisted when this runs (the engine's persist-before-effects rule), so the
   * shell may deliver it exactly once and report the outcome back as a `confirm` input.
   *
   * The text is a bank key and its values, like `ShowNotification`, and `generic`
   * carries `privateNotifications` the same way (FR-I12). `clampedFrom` is set by the
   * policy when the decided level was above what can be delivered; the **shell** turns
   * that into the ladder notice — `overlay_disabled` or `sound_disabled`, whichever names
   * the highest rung given up (D-115) — because the shell is what knows which channels
   * exist (D-067). It names the channel rather than the rung, so core never learns what a
   * channel is.
   */
  | {
      type: "DeliverAlert";
      sessionId: string;
      interventionId: string;
      episodeId: string;
      level: InterventionLevel;
      clampedFrom?: InterventionLevel;
      titleKey: MessageKey;
      bodyKey: MessageKey;
      /** Which variant of a rotated key to show (`nudge.l1` has three). */
      variant: number;
      vars: FxVars;
      generic: boolean;
    }
  /**
   * The aggregate-tier record of a check-in (DATA_MODEL §2 `InterventionRecord`),
   * written once the delivery has settled. It carries no host and no title.
   */
  /**
   * The Strict overlay (OVERLAY_SPEC §2, FR-I6, D-093), emitted with `DeliverAlert` for a
   * level-3 decision and never on its own.
   *
   * **It is an effect and not a reaction to the state** because showing the overlay is a
   * *delivery*, and this day's whole argument is that a delivery's outcome has to reach
   * the `InterventionRecord`. Driven from a state-change observer, as the first wiring
   * did, the overlay runs after `confirm` has already written the record, so
   * `deliveredVia` could only ever claim `"overlay"` on the strength of the decided level
   * — which is precisely the untruth D-077 removed.
   *
   * The shell resolves the countdown and the copy itself: a level and a tab is everything
   * core can honestly say about it, and the message bank is the shell's (ADR-0007).
   */
  | {
      type: "ShowOverlay";
      interventionId: string;
      tabId: number;
      /**
       * The session's task label, so the shell can render the overlay's title without a
       * storage read inside an effect (`DeliverAlert` carries it the same way). Whether it
       * is *shown* is still the shell's call: `prefs.overlay.showTaskLabel` decides, and
       * the generic title is the default, because anything rendered into a page's DOM is
       * readable by the site (OVERLAY_SPEC §1.3).
       */
      taskLabel: string;
    }
  /**
   * The level-2 check-in sound (AUDIO_SPEC §4, FR-I9, ADR-0012), emitted with
   * `DeliverAlert` for a level-2 decision and never on its own.
   *
   * **It is an effect with an outcome**, folded into the one `confirm`, for the same reason
   * `ShowOverlay` is (D-093, D-088): a sound Chrome refused and a sound that played are
   * different facts, and `deliveredVia` must not blur them. ADR-0009's rung 2 names
   * `"sound"` and nothing else, so a level-2 record whose `deliveredVia` omits it says, to
   * anyone reading it later, exactly what was missing.
   *
   * **It carries only the intervention's id.** Not the tone, not the volume: those are
   * preferences, and the shell reads them at the moment of delivery (ADR-0007). Not a tab,
   * because a sound has nothing to do with a page — which is also why sound is never
   * "undetermined" in B-022's sense, and why `undeterminedChannels()` keeps its narrow rule.
   *
   * **And nothing takes it down again.** A sound is fire-and-forget: it ends by itself in
   * under a second, so there is no state observer reconciling it, no `removeStale`
   * analogue, nothing asking "does the state say there should be a sound". ADR-0011 exists
   * because the overlay's on-screen *persistence* was reconciled against `pending` — which
   * means "a delivery was attempted", never "the user has not answered yet" — and it cost
   * Day 16 its merge. The overlay needed reconciling because it persists; the sound does
   * not. If a later day adds a looping or repeating sound, that day reopens this paragraph.
   */
  | { type: "PlaySound"; interventionId: string }
  | { type: "RecordIntervention"; record: InterventionRecord }
  /**
   * A notice for the next snapshot (API_CONTRACTS §6). The engine holds the notice list
   * for the wake, so the reducer names the code and the engine decides it is new.
   */
  | { type: "RaiseNotice"; code: NoticeCode }
  /** A diagnostic code (error codes only, ARCHITECTURE §10). */
  | { type: "Diag"; code: string };

export type ReduceResult = {
  state: ActiveState | null;
  effects: Effect[];
  error?: ErrorCode;
  /** Reply data for commands (e.g. `{sessionId}`, or `{activeSessionId}` with invalid_state). */
  data?: Readonly<Record<string, unknown>>;
};
