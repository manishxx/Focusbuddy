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
  return {
    async get() {
      const now = deps.now();
      const hit = cached;
      if (hit !== null && now - hit.at < ttl) return hit.value;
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
      cached = { at: now, value };
      return value;
    },
    invalidate() {
      cached = null;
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
