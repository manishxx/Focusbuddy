/**
 * The observe context (OBSERVATION_SPEC §3): the preferences and our own origin that
 * the pure pipeline needs on every run.
 *
 * It is cached for `CONTEXT_TTL_MS` so that a burst of observations is not a burst of
 * storage reads. m7: the cache is dropped on **any** preferences write, so a changed
 * `incognitoMonitoring` or `userExclusions` takes effect on the next observation
 * rather than up to 30 s later — "the user turned monitoring off" must not keep
 * recording for half a minute. `withPrefsInvalidation` wraps the repositories, so the
 * Day 20 settings page gets this for free whatever route it writes through.
 *
 * A failed read falls back to the private defaults: no incognito monitoring, no extra
 * exclusions (nothing is recorded that the user has not allowed).
 */
import type { ObserveContext } from "../../core/observation";
import type { Preferences } from "../../core/types";

export const CONTEXT_TTL_MS = 30_000;

export type ContextDeps = {
  now: () => number;
  /** Reads the preferences (through the engine queue, in the service worker). */
  readPrefs: () => Promise<Pick<Preferences, "incognitoMonitoring" | "userExclusions">>;
  /** `chrome-extension://<id>`, with no trailing slash. */
  ownExtensionOrigin: () => string;
  ttlMs?: number;
};

export interface ContextCache {
  /** The context, from the cache when it is fresh. */
  get(): Promise<ObserveContext>;
  /** Drops the cache; the next `get()` reads again. */
  invalidate(): void;
  /** How many preference reads this cache has made (tests assert it). */
  reads(): number;
}

export function createContextCache(deps: ContextDeps): ContextCache {
  const ttl = deps.ttlMs ?? CONTEXT_TTL_MS;
  let cached: { at: number; value: ObserveContext } | null = null;
  let reads = 0;
  // D-064: the generation this cache is on. `invalidate()` bumps it, and a read that
  // started on an older generation is used but NOT stored. Without this, a read in
  // flight across a preferences write lands *after* the invalidation and caches the
  // pre-write value for a further TTL — which is exactly what m7 exists to prevent
  // ("the user turned monitoring off" must not keep recording for half a minute).
  // While the prefs read went through the engine's queue that race could not happen;
  // D-062 took it off the queue to break a deadlock, so the ordering is re-established
  // here, where it belongs, rather than by serialising every observation behind the
  // reducer again.
  let generation = 0;
  return {
    async get() {
      const now = deps.now();
      const hit = cached;
      if (hit !== null && now - hit.at < ttl) return hit.value;
      const startedOn = generation;
      reads += 1;
      let incognitoMonitoring = false;
      let userExclusions: readonly string[] = [];
      try {
        const prefs = await deps.readPrefs();
        incognitoMonitoring = prefs.incognitoMonitoring;
        userExclusions = prefs.userExclusions;
      } catch {
        // The private defaults stay in place.
      }
      const value: ObserveContext = {
        incognitoMonitoring,
        userExclusions,
        ownExtensionOrigin: deps.ownExtensionOrigin(),
      };
      // Stale generation: a write invalidated the cache while this read was in flight,
      // so `value` may predate it. The caller gets it (it is the best that was readable
      // when it asked) and the next `get()` reads again.
      if (startedOn === generation) cached = { at: now, value };
      return value;
    },
    invalidate() {
      cached = null;
      generation += 1;
    },
    reads: () => reads,
  };
}

/** The one write path for preferences; `update`, `put` and `reset` all pass through it. */
export type PrefsWrites<T> = {
  get: T;
  update: (patch: unknown) => Promise<unknown>;
  put: (value: unknown) => Promise<unknown>;
  reset: () => Promise<unknown>;
};

/**
 * Returns `repos` with its `prefs` repository wrapped so that every successful write
 * invalidates the context cache (m7). Reads are passed straight through.
 */
export function withPrefsInvalidation<R extends { prefs: P }, P extends PrefsWrites<P["get"]>>(
  repos: R,
  invalidate: () => void,
): R {
  const { prefs } = repos;
  const after = <T>(result: T): T => {
    invalidate();
    return result;
  };
  return {
    ...repos,
    prefs: {
      ...prefs,
      update: (patch: unknown) => prefs.update(patch).then(after),
      put: (value: unknown) => prefs.put(value).then(after),
      reset: () => prefs.reset().then(after),
    },
  };
}
