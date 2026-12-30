/**
 * ADR-0010 / D-086: the persisted mute, `policy.quiet`.
 *
 * One `storage.local` key holding one instant. Absence is the default, so an install, a
 * wiped key and a key that failed validation all read the same — not muted — and no
 * migration is needed for any of them.
 */
import { describe, expect, it } from "vitest";
import { validateQuiet } from "../../../src/core/storage/validate";
import { deleteAllStorage, KEY_UI_SNAPSHOT } from "../../../src/shell/storage/deleteAll";
import {
  KEY_ACTIVE,
  KEY_DIAG,
  KEY_META,
  KEY_OVERRIDES,
  KEY_PREFS,
  KEY_QUIET,
  LOCAL_KEYS,
  quietRepo,
} from "../../../src/shell/storage/kvRepos";
import { memoryKv } from "../../../src/shell/storage/memoryKv";
import { openStorage } from "../../../src/shell/storage/openStorage";
import { freshFactory, keyRange } from "./fixtures";

describe("validateQuiet", () => {
  it("accepts one instant and nothing else", () => {
    expect(validateQuiet({ mutedUntil: 1_000 })).toEqual({ ok: true, value: { mutedUntil: 1_000 } });
  });

  it("rejects an extra field, so the key cannot grow a second meaning by accident", () => {
    const r = validateQuiet({ mutedUntil: 1_000, pinnedToSession: true });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors).toContain("quiet.pinnedToSession:unknown_key");
  });

  it("rejects the shapes a hand-edited or corrupt key can hold", () => {
    for (const bad of [undefined, null, 1_000, "1000", [], {}, { mutedUntil: "soon" }, { mutedUntil: -1 }]) {
      expect(validateQuiet(bad).ok, JSON.stringify(bad) ?? "undefined").toBe(false);
    }
  });
});

describe("quietRepo", () => {
  it("reads null when nothing is stored: absence is the default", async () => {
    expect(await quietRepo(memoryKv()).get()).toBeNull();
  });

  it("round-trips an instant", async () => {
    const local = memoryKv();
    const repo = quietRepo(local);
    expect(await repo.set(5_000)).toEqual({ ok: true });
    expect(await local.get(KEY_QUIET)).toEqual({ mutedUntil: 5_000 });
    expect(await repo.get()).toBe(5_000);
  });

  it("refuses an invalid write and leaves the key alone", async () => {
    const local = memoryKv();
    const repo = quietRepo(local);
    await repo.set(5_000);
    const r = await repo.set("later");
    expect(r.ok).toBe(false);
    expect(await repo.get(), "a refused write must not clear the mute that was there").toBe(5_000);
  });

  it("treats a corrupt value as absent rather than trusting it", async () => {
    // A corrupt quiet must not be able to silence the product for ever, and the error
    // can only ever be in the direction of less quiet.
    const local = memoryKv({ [KEY_QUIET]: { mutedUntil: Number.POSITIVE_INFINITY } });
    expect(await quietRepo(local).get()).toBeNull();
    const wrongShape = memoryKv({ [KEY_QUIET]: 9_999_999_999 });
    expect(await quietRepo(wrongShape).get()).toBeNull();
  });

  it("clears", async () => {
    const local = memoryKv();
    const repo = quietRepo(local);
    await repo.set(5_000);
    await repo.clear();
    expect(await repo.get()).toBeNull();
    expect(local.keys()).not.toContain(KEY_QUIET);
  });
});

describe("the key's place in the storage layer", () => {
  it("joins LOCAL_KEYS, so migrations carry it like every other owned key", () => {
    expect(LOCAL_KEYS).toContain(KEY_QUIET);
    expect([...LOCAL_KEYS]).toEqual([KEY_PREFS, KEY_OVERRIDES, KEY_ACTIVE, KEY_META, KEY_DIAG, KEY_QUIET]);
  });

  it("openStorage hands out a repository for it", async () => {
    const local = memoryKv();
    const r = await openStorage({
      local,
      session: memoryKv(),
      idbFactory: freshFactory(),
      now: () => 1,
      idbKeyRange: keyRange,
    });
    await r.repos.quiet.set(7_000);
    expect(await r.repos.quiet.get()).toBe(7_000);
    r.close();
  });

  it("deleteAll clears it, keepPrefs or not", async () => {
    // No code in `deleteAll` names this key: step 5 is `local.clear()`, which takes the
    // whole area, and `keepPrefs` re-writes **only** the preferences. A mute is not a
    // preference, so "delete all my data" ends it. Asserted because the ADR requires it,
    // and because a future `keepPrefs`-style exception would have to fail this test.
    for (const keepPrefs of [false, true]) {
      const local = memoryKv();
      const session = memoryKv();
      const factory = freshFactory();
      const r = await openStorage({
        local,
        session,
        idbFactory: factory,
        now: () => 1,
        idbKeyRange: keyRange,
      });
      await r.repos.quiet.set(7_000);
      const { prefs } = await r.repos.prefs.get();
      const out = await deleteAllStorage({
        local,
        session,
        idbFactory: factory,
        closeFns: [r.close],
        keepPrefs,
        prefs,
        now: () => 1,
      });
      expect(out.failed, `keepPrefs=${String(keepPrefs)}`).toEqual([]);
      expect(local.keys(), `keepPrefs=${String(keepPrefs)}`).not.toContain(KEY_QUIET);
      expect(await quietRepo(local).get()).toBeNull();
      expect(session.keys()).toEqual([KEY_UI_SNAPSHOT]);
    }
  });
});
