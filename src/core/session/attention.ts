/**
 * Attention derivation (ATTENTION_SPEC §2, D-034). **The only place `attention` is
 * computed.** Nothing else in the codebase may build an `Attention` value: the
 * validator cross-checks every stored `ActiveState` against this function, so a
 * second implementation would make its own records invalid.
 *
 * `chrome.idle` and window focus are orthogonal — the browser can be unfocused while
 * the user types in another app, and the screen can lock while Chrome holds focus —
 * so `attention` is derived from both raw signals **by severity**, never from
 * whichever event arrived last (which would report ACTIVE_INPUT for a locked screen
 * the moment focus returned).
 */
import type { ActiveState, Attention, IdleStateName } from "../types";

/** The two raw signals `ActiveState` stores (DATA_MODEL v1.6). */
export type AttentionSignals = {
  /** Last value from `chrome.idle` (`onStateChanged` or `queryState`). */
  idleState: IdleStateName;
  /** Last **debounced** value from `windows.onFocusChanged` (ATTENTION_SPEC §3.1). */
  browserFocused: boolean;
};

/** A session starts "the user is here": `chrome.idle` active, browser focused (§2.1). */
export const DEFAULT_SIGNALS: AttentionSignals = { idleState: "active", browserFocused: true };

/** Chrome refuses `idle.setDetectionInterval` below 15 s (FR-M3). */
export const MIN_DETECTION_INTERVAL_SEC = 15;

/**
 * Severity: locked > idle > unfocused > active. A locked screen outranks an unfocused
 * window, and both outrank "the user is typing somewhere else".
 */
export function deriveAttention(signals: AttentionSignals): Attention {
  if (signals.idleState === "locked") return "LOCKED";
  if (signals.idleState === "idle") return "IDLE";
  if (!signals.browserFocused) return "BROWSER_UNFOCUSED";
  return "ACTIVE_INPUT";
}

/** The two attention values that mean "the person is away from the machine" (§5). */
export function isAbsent(attention: Attention): boolean {
  return attention === "IDLE" || attention === "LOCKED";
}

/**
 * The inverse of the ladder, for the DATA_MODEL v1.7 back-fill of a v1.5 record
 * (D-036 M4). It lives here so the ladder and its inverse cannot drift apart; every
 * value round-trips (`deriveAttention(signalsForAttention(a)) === a`), which the
 * tests assert for all four.
 */
export function signalsForAttention(attention: Attention): AttentionSignals {
  switch (attention) {
    case "LOCKED":
      return { idleState: "locked", browserFocused: true };
    case "IDLE":
      return { idleState: "idle", browserFocused: true };
    case "BROWSER_UNFOCUSED":
      return { idleState: "active", browserFocused: false };
    case "ACTIVE_INPUT":
      return { idleState: "active", browserFocused: true };
  }
}

/**
 * Applies a raw-signal change to a state. `attentionSince` moves **only when the
 * derived value changes**, so flapping in a raw signal that doesn't change the
 * derived value costs nothing (§2).
 *
 * `absentSince` (v1.7, D-036 M2) is a different quantity: the first moment of the
 * current continuous IDLE-or-LOCKED run. `attentionSince` is a flapping optimisation
 * and was being used as the absence clock as well, so locking a screen that had
 * already been idle for 25 minutes restarted the 10-minute lock clock and banked the
 * difference as session time. The two are now separate: `attentionSince` for display
 * and segments, `absentSince` for the auto-pause.
 */
export function withSignals(
  state: ActiveState,
  patch: Partial<AttentionSignals>,
  at: number,
): { state: ActiveState; changed: boolean } {
  const signals: AttentionSignals = {
    idleState: patch.idleState ?? state.idleState,
    browserFocused: patch.browserFocused ?? state.browserFocused,
  };
  const attention = deriveAttention(signals);
  const changed = attention !== state.attention;
  if (!changed && signals.idleState === state.idleState && signals.browserFocused === state.browserFocused) {
    return { state, changed: false };
  }
  // The run continues while the person is still away, whatever the severity does.
  const absentSince = isAbsent(attention) ? (state.absentSince ?? at) : undefined;
  const next: ActiveState = {
    ...state,
    ...signals,
    attention,
    ...(changed && { attentionSince: at }),
    ...(absentSince !== undefined && { absentSince }),
  };
  if (absentSince === undefined) delete next.absentSince;
  return { state: next, changed };
}

/** `prefs.idleThresholdSec` as `idle.setDetectionInterval` will accept it (FR-M3). */
export function detectionIntervalSec(seconds: number): number {
  if (!Number.isFinite(seconds)) return MIN_DETECTION_INTERVAL_SEC;
  return Math.max(MIN_DETECTION_INTERVAL_SEC, Math.floor(seconds));
}
