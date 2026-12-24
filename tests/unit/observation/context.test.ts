// OBSERVATION_SPEC §3 and review m7: the observe-context cache, and the rule that any
// preferences write drops it at once instead of waiting out the TTL.
import { describe, expect, it } from "vitest";
import { createContextCache, CONTEXT_TTL_MS, withPrefsInvalidation } from "../../../src/shell/observation/context";
import { OWN_ORIGIN } from "./helpers";

type Prefs = { incognitoMonitoring: boolean; userExclusions: string[] };

function rig(start = 1_000) {
  let now = start;
  let prefs: Prefs = { incognitoMonitoring: false, userExclusions: ["a.example"] };
  let fail = false;
  const cache = createContextCache({
    now: () => now,
    ownExtensionOrigin: () => OWN_ORIGIN,
    readPrefs: () => (fail ? Promise.reject(new Error("storage")) : Promise.resolve(prefs)),
  });
  return {
    cache,
    advance: (ms: number) => (now += ms),
    set: (next: Prefs) => (prefs = next),
    break: (on: boolean) => (fail = on),
  };
}

describe("the observe context cache", () => {
  it("reads once and serves the cache inside the TTL", async () => {
    const r = rig();
    const first = await r.cache.get();
    expect(first).toEqual({
      incognitoMonitoring: false,
      userExclusions: ["a.example"],
      ownExtensionOrigin: OWN_ORIGIN,
    });
    r.advance(CONTEXT_TTL_MS - 1);
    expect(await r.cache.get()).toBe(first); // the same object: no read
    expect(r.cache.reads()).toBe(1);
    r.advance(1);
    await r.cache.get();
    expect(r.cache.reads()).toBe(2);
  });

  it("falls back to the private defaults when the read fails", async () => {
    const r = rig();
    r.break(true);
    expect(await r.cache.get()).toEqual({
      incognitoMonitoring: false,
      userExclusions: [],
      ownExtensionOrigin: OWN_ORIGIN,
    });
  });

  // m7: before the fix, turning incognito monitoring off (or adding an exclusion) could
  // keep being ignored for up to 30 s — i.e. the extension went on recording pages the
  // user had just excluded.
  it("a preferences write invalidates it immediately (m7)", async () => {
    const r = rig();
    expect((await r.cache.get()).incognitoMonitoring).toBe(false);
    r.set({ incognitoMonitoring: true, userExclusions: ["b.example"] });
    // Without the invalidation the old value survives the whole TTL.
    r.advance(1_000);
    expect((await r.cache.get()).incognitoMonitoring).toBe(false);

    const writes: string[] = [];
    const repos = withPrefsInvalidation(
      {
        prefs: {
          get: () => Promise.resolve({ prefs: r }),
          update: (patch: unknown) => (writes.push(`update:${String(patch)}`), Promise.resolve({ ok: true })),
          put: (value: unknown) => (writes.push(`put:${typeof value}`), Promise.resolve({ ok: true })),
          reset: () => (writes.push("reset"), Promise.resolve({ ok: true })),
        },
        other: "kept",
      },
      () => r.cache.invalidate(),
    );
    expect(repos.other).toBe("kept");

    await repos.prefs.update("patch");
    expect(writes).toEqual(["update:patch"]);
    expect((await r.cache.get()).incognitoMonitoring).toBe(true);
    expect((await r.cache.get()).userExclusions).toEqual(["b.example"]);

    // put and reset invalidate too, so no write route can leave a stale context.
    r.set({ incognitoMonitoring: false, userExclusions: [] });
    await repos.prefs.put({});
    expect((await r.cache.get()).incognitoMonitoring).toBe(false);
    r.set({ incognitoMonitoring: true, userExclusions: [] });
    await repos.prefs.reset();
    expect((await r.cache.get()).incognitoMonitoring).toBe(true);
    expect(writes).toEqual(["update:patch", "put:object", "reset"]);
  });
});
