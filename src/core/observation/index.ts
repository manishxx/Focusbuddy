/** Activity observation (OBSERVATION_SPEC, ARCHITECTURE §5.2): pure pipeline. */
export { observe, dedupKey } from "./observe";
export { classifyPreliminary } from "./classify";
export { exclusionReason, isExcludedPage } from "./exclude";
export type { ExclusionReason } from "./exclude";
export { isPlaceholderTitle, LOADING_TITLES } from "./placeholder";
export {
  ALLOWED_SCHEMES,
  INTERNAL_SCHEMES,
  PATH_HINT_MAX,
  authorityHost,
  collapsePath,
  decodeSafe,
  fragmentParts,
  normalise,
  normaliseHost,
  normaliseParsed,
  parseUrl,
  pathHintOf,
} from "./normalise";
export type { Normalised, NormaliseResult, ParsedUrl } from "./normalise";
export type {
  Classification,
  DropReason,
  Observation,
  ObservationFlags,
  ObservationResult,
  ObserveContext,
  RawObservation,
} from "./types";
