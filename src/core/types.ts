/**
 * Shared domain types for the core (ARCHITECTURE §3).
 * Persisted record shapes follow docs/DATA_MODEL.md §2 (v1.5). The validators in
 * ./storage/validate.ts are the runtime counterpart of these types.
 */

/** Epoch milliseconds, as returned by Clock.now(). */
export type EpochMs = number;

export type Mode = "gentle" | "adaptive" | "strict";

// ---- settings tier ----

export type Preferences = {
  schemaVersion: 1;
  defaultMode: Mode;
  /** 60–600, default 90 */
  driftThresholdSec: number;
  /** 10–120, default 20 */
  recoveryThresholdSec: number;
  /** 15–1800, default 300 */
  idleThresholdSec: number;
  /** defaults 15/10/5, minimums 10/5/3 */
  cooldownMin: { gentle: number; adaptive: number; strict: number };
  /** 1–6, default 4 */
  maxPerHour: number;
  /** 1–30, default 12 */
  maxPerSession: number;
  sound: { enabled: boolean; tone: SoundTone; volume: number };
  notificationsEnabled: boolean;
  notificationsSeen: null | boolean;
  shortcutMuteMin: 15 | 60 | -1;
  privateNotifications: boolean;
  overlay: { enabled: boolean; countdownSec: 5 | 6 | 7 | 8 | 9 | 10; showTaskLabel: boolean };
  /** Device local time "HH:MM"; may cross midnight. */
  quietHours: null | { start: string; end: string };
  incognitoMonitoring: boolean;
  /** hosts, ≤ 200 */
  userExclusions: string[];
  /** 0–90, default 30; 0 = keep nothing */
  retentionDays: number;
  ai: { enabled: false; provider: "none" | "mock" };
  onboardingDone: boolean;
};

export type SoundTone = "chime" | "soft" | "bell";

export type Override = { host: string; titleSubstring?: string; createdAt: number };

// ---- raw tier (session life only; storage.local) ----

export type SessionState = "ACTIVE" | "PAUSED" | "ON_BREAK" | "ENDING";

export type Attention = "ACTIVE_INPUT" | "IDLE" | "LOCKED" | "BROWSER_UNFOCUSED";

/** `chrome.idle` states (DATA_MODEL v1.6 `ActiveState.idleState`). */
export type IdleStateName = "active" | "idle" | "locked";

export type PauseKind = "pause" | "break" | "auto_absent";

export type DriftPhase = "ON_TASK" | "DRIFT_PENDING" | "DRIFTED" | "RECOVERING";

export type InterventionLevel = 1 | 2 | 3;

export type SessionConfig = {
  /** ≤ 120 */
  taskLabel: string;
  /** ≤ 300 */
  objective: string;
  /** ≤ 500 */
  nextStep?: string;
  /** ≤ 50, normalised (lowercase, no www.) */
  allowedHosts: string[];
  /** ≤ 40 */
  keywords: string[];
  mode: Mode;
};

export type ActiveSession = SessionConfig & {
  id: string;
  state: SessionState;
  startedAt: number;
  plannedMin: number;
  extensionsMin: number;
  pauses: Array<{ from: number; to?: number; kind: PauseKind }>;
  breakEndsAt?: number;
  ending?: { endReason: EndReason; endedAt: number };
  awaitingContinue?: boolean;
  awaySince?: number;
};

/**
 * DATA_MODEL v1.3: attempt time (epoch ms) per notification. A notification whose
 * timestamp is set is never shown again, so a restart can't replay it (NFR-3, AC-02).
 */
export type Notified = { start?: number; continuePrompt?: number; breakOver?: number; breakRepeat?: number };

export type ActiveState = {
  schemaVersion: 1;
  session: ActiveSession;
  lastSeenAt: number;
  /**
   * v1.6 (D-034): **derived** from `idleState` and `browserFocused` by severity
   * (locked > idle > unfocused > active). `src/core/session/attention.ts` is the only
   * place that computes it, and `validateActiveState` rejects a record where the
   * stored value disagrees with the two raw signals.
   */
  attention: Attention;
  /** v1.3: when `attention` last changed (auto-pause timing). */
  attentionSince: number;
  /** v1.6: last value from `chrome.idle` (raw signal). */
  idleState: IdleStateName;
  /** v1.6: last debounced `windows.onFocusChanged` value (raw signal, ATTENTION_SPEC §3.1). */
  browserFocused: boolean;
  /**
   * v1.7 (D-036): the first moment of the current continuous `IDLE`-or-`LOCKED` run —
   * the absence clock the auto-pause reads. Absent whenever `attention` is
   * `ACTIVE_INPUT` or `BROWSER_UNFOCUSED`. `attentionSince` is a flapping optimisation
   * and moves whenever the derived value changes, which is a different quantity.
   */
  absentSince?: number;
  /** v1.3 (D-022): time the browser was closed during this session (counts as session time; summary awayMin). */
  awayMs: number;
  /** v1.3: attempt time per notification (no replay after restart). */
  notified: Notified;
  /**
   * v1.4 (D-028): `obsKey` is gone. The dedup key contains the title, so it lives in
   * the shell's memory only and dies with the SW (OBSERVATION_SPEC §3.4). `host` is
   * absent when the open segment is EXCLUDED, internal or ephemeral (invariant 2).
   *
   * v1.5 (D-031): `reason` is kept too. A `ReasonCode` is an enum, not a value derived
   * from a title, so D-028 does not forbid it — and without it the reducer could
   * neither close the open segment with its true reason nor notice a reason-only
   * change (a placeholder title becoming the real one).
   */
  current?: {
    segmentSeq: number;
    tabId: number;
    host?: string;
    class: RelevanceClass;
    reason: ReasonCode;
    since: number;
  };
  drift: { phase: DriftPhase; since: number; accumulatedMs: number; episodeId?: string };
  /**
   * v1.8 (D-044, DRIFT_SPEC §5): drift episodes opened and recoveries completed in
   * this session. **Optional, absent read as 0**, so an `ActiveState` written by the
   * Day 11 build stays valid: there is no required field to migrate and no live
   * session to destroy (D-036's M4 answered in the design).
   *
   * They are counters rather than values derived from the records, because the
   * segments they would be derived from are purged when the summary is committed, and
   * an episode is not a property of any one segment. They live at the top level, not
   * inside `drift`, because every pause, break and resume replaces the whole `drift`
   * object with a fresh ON_TASK one.
   */
  driftEpisodes?: number;
  recoveries?: number;
  lastRelevant?: { tabId: number; host: string; at: number };
  policy: {
    level: 0 | 1 | 2 | 3;
    lastDeliveredAt?: number;
    deliveredAt: number[];
    sessionCount: number;
    repeatsByEpisode: Record<string, number>;
    mutedUntil?: number;
  };
  pending?: {
    interventionId: string;
    episodeId: string;
    level: InterventionLevel;
    createdAt: number;
    attemptedAt?: number;
    tabId: number;
    host?: string;
  };
  sessionOverrides: Override[];
  segSeq: number;
};

export type EndReason = "time_up" | "user_stop" | "expired_while_closed" | "stale_pause" | "deleted_all";

export type SegmentAttention = Attention | "AWAY";

/** IndexedDB "segments" (raw tier). NO title, NO path, NO URL, ever. */
export type Segment = {
  sessionId: string;
  seq: number;
  start: number;
  end?: number;
  /** absent if EXCLUDED, internal or ephemeral (incognito) */
  host?: string;
  class: RelevanceClass;
  reason: ReasonCode;
  attention: SegmentAttention;
};

// ---- aggregate tier (kept for retentionDays) ----

export type DeliveryChannel = "badge" | "panel" | "notification" | "sound" | "overlay" | "page";

export type InterventionResponse =
  "back" | "relevant" | "break" | "mute" | "stop" | "continue" | "dismissed" | "ignored";

/** No hosts, no titles. */
export type InterventionRecord = {
  sessionId: string;
  id: string;
  episodeId: string;
  level: InterventionLevel;
  createdAt: number;
  deliveredVia: DeliveryChannel[];
  response?: InterventionResponse;
  respondedAt?: number;
};

export type SessionSummary = {
  focusedMin: number;
  uncertainMin: number;
  driftMin: number;
  idleMin: number;
  awayMin: number;
  breakMin: number;
  excludedMin: number;
  driftEpisodes: number;
  recoveries: number;
  interventions: number;
  responses: Record<string, number>;
  /** ≤ 10; RELEVANT hosts only */
  relevantHosts: Array<{ host: string; minutes: number }>;
  otherMinutes: number;
  objectiveDone?: boolean;
};

export type SessionRecord = {
  id: string;
  startedAt: number;
  endedAt: number;
  endReason: EndReason;
  taskLabel: string;
  objective: string;
  mode: Mode;
  plannedMin: number;
  actualMin: number;
  summary: SessionSummary;
};

export type RelevanceClass = "RELEVANT" | "UNCERTAIN" | "LIKELY_IRRELEVANT" | "EXCLUDED";

export type ReasonCode =
  | "excluded"
  | "internal"
  | "placeholder"
  | "override"
  | "allowed_host"
  | "keyword"
  | "distraction_rule"
  | "mixed_use_no_match"
  | "not_allowed_no_match"
  | "ai"
  | "ephemeral"
  /**
   * **Legacy only (Day 09/10 records).** No code path produces it since Day 11: the
   * classifier (CLASSIFIER_SPEC §3) always reaches one of the reasons above, and
   * `tests/unit/classify/classify.test.ts` asserts that over the whole flag space.
   *
   * It stays in the union, and in the validators' accepted set, because a live
   * `ActiveState.current.reason` or a stored `Segment.reason` written by a Day 09/10
   * build may hold it. Removing it would make those records invalid and destroy a
   * running session on upgrade — D-036's M4 applied before it bites (§8, D-038).
   */
  | "unclassified";

// ---- system ----

export type Meta = { schemaVersion: 1; installedAt: number };

/** Diagnostic entry: an error code only, never user data. */
export type DiagEntry = { at: number; code: string };
