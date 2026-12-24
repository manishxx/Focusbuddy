/**
 * Observation pipeline types (OBSERVATION_SPEC §3). Pure: no `chrome`, no DOM.
 *
 * The raw URL and title live in `RawObservation` and in `Observation.volatile` only.
 * Everything the engine may persist is in the non-volatile part of `Observation`
 * (DATA_MODEL invariant 1, D-028): a tab id, a host, flags and a timestamp.
 */
import type { EpochMs, RelevanceClass, ReasonCode } from "../types";

/** What the shell reads from Chrome for one context change. In memory only. */
export type RawObservation = {
  tabId: number;
  windowId: number;
  /** Raw, in memory only. */
  url: string;
  /** Raw, in memory only. */
  title: string;
  incognito: boolean;
  at: EpochMs;
};

export type ObserveContext = {
  incognitoMonitoring: boolean;
  /** Preferences `userExclusions` (hosts). */
  userExclusions: readonly string[];
  /** `chrome-extension://<own id>`; used to recognise our own pages. */
  ownExtensionOrigin: string;
};

export type ObservationFlags = {
  excluded: boolean;
  internal: boolean;
  placeholder: boolean;
  ephemeral: boolean;
};

/** Safe to log, safe to store — except `volatile`, which the engine never persists. */
export type Observation = {
  tabId: number;
  /** Absent when excluded / internal / ephemeral, or when the URL yields no host. */
  host?: string;
  flags: ObservationFlags;
  at: EpochMs;
  /** In-memory only; stripped before the engine persists anything. */
  volatile?: { title: string; pathHint?: string };
};

export type DropReason = "no_url" | "unsupported_scheme" | "incognito_off" | "malformed_url";

export type ObservationResult = { kind: "drop"; why: DropReason } | { kind: "observation"; obs: Observation };

/**
 * What `ReduceContext.classify` returns (ARCHITECTURE §5.3, CLASSIFIER_SPEC §4).
 *
 * `confidence` is **in memory only**: no stored record carries it (DATA_MODEL §2), and
 * Day 12's drift evaluator reads `class` alone. It exists for FR-C1, for the fixture
 * suite, and as the gate a future AI step would use — `low` for step 9 only, the one
 * verdict reached purely by the absence of evidence. Nothing else consumes it in V1.
 */
export type Classification = { class: RelevanceClass; reason: ReasonCode; confidence: Confidence };

export type Confidence = "high" | "low";
