/**
 * Storage limits the pure core and the repositories must agree on (DATA_MODEL §7,
 * invariant 6).
 *
 * `SEGMENT_CAP` lives here, not in the IndexedDB layer, because **both** sides need
 * it: at the cap the repository stops inserting and extends the last row instead, so
 * the reducer has to stop incrementing `segSeq` at `SEGMENT_CAP - 1` or
 * `current.segmentSeq` would name a row that does not exist and a seq-aware close
 * would be refused for ever (OBSERVATION_SPEC §3.3, D-032 / review C1).
 *
 * Pure data: no clock, no `chrome`, no DOM.
 */

/** Invariant 6: at most this many segments per session. */
export const SEGMENT_CAP = 5_000;
