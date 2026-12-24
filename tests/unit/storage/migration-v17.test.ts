// DATA_MODEL v1.7 (D-036 M4): the back-fill of the raw attention signals into a record
// written by a build that predates them. The fixture in ./fixtures/day09-active.json is
// the shape the Day 09 build wrote and validated, captured from
// `git show 7a0ffe1:tests/unit/storage/fixtures.ts`; Day 10 made `idleState` and
// `browserFocused` required under an unchanged `schemaVersion`, so without a migration
// reloading the unpacked build with a session running read it back as corrupt, purged
// it and purged its segments with it.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { signalsForAttention } from "../../../src/core/session/attention";
import { backfillActiveState, KEY_ACTIVE } from "../../../src/core/storage/migrations";
import { validateActiveState } from "../../../src/core/storage/validate";
import type { Attention } from "../../../src/core/types";

function day09(over: Record<string, unknown> = {}): Record<string, unknown> {
  const path = fileURLToPath(new URL("./fixtures/day09-active.json", import.meta.url));
  return { ...(JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>), ...over };
}

const activeOf = (data: Record<string, unknown>): Record<string, unknown> =>
  data[KEY_ACTIVE] as Record<string, unknown>;

describe("the v1.7 back-fill", () => {
  it("the captured Day 09 record is rejected by the v1.7 validator untouched", () => {
    const r = validateActiveState(day09());
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors).toContain("active.idleState:missing");
      expect(r.errors).toContain("active.browserFocused:missing");
    }
  });

  it("back-fills ACTIVE_INPUT and the record then validates, keeping every other field", () => {
    const before = day09();
    const after = backfillActiveState({ [KEY_ACTIVE]: before });
    const record = activeOf(after);
    expect(record.idleState).toBe("active");
    expect(record.browserFocused).toBe(true);
    expect(record.absentSince).toBeUndefined();
    const r = validateActiveState(record);
    expect(r.ok ? [] : r.errors).toEqual([]);
    // Nothing else moved: the session, the open segment and the counters survive.
    expect({ ...record, idleState: undefined, browserFocused: undefined }).toEqual({
      ...before,
      idleState: undefined,
      browserFocused: undefined,
    });
  });

  it("every stored attention round-trips to signals that derive back to it", () => {
    const cases: Array<[Attention, string, boolean]> = [
      ["ACTIVE_INPUT", "active", true],
      ["BROWSER_UNFOCUSED", "active", false],
      ["IDLE", "idle", true],
      ["LOCKED", "locked", true],
    ];
    for (const [attention, idleState, browserFocused] of cases) {
      expect(signalsForAttention(attention)).toEqual({ idleState, browserFocused });
      const record = activeOf(backfillActiveState({ [KEY_ACTIVE]: day09({ attention }) }));
      expect(record.idleState).toBe(idleState);
      expect(record.browserFocused).toBe(browserFocused);
      // An absence carries its clock, taken from the old record's attentionSince: the
      // strict derivation cross-check in the validator stays strict, so a record that
      // was away must arrive with both halves right.
      expect(record.absentSince).toBe(attention === "IDLE" || attention === "LOCKED" ? 1_000 : undefined);
      const r = validateActiveState(record);
      expect(r.ok ? [] : r.errors).toEqual([]);
    }
  });

  it("is idempotent, and returns the identical object when there is nothing to do", () => {
    const data = { [KEY_ACTIVE]: day09() };
    const once = backfillActiveState(data);
    expect(once).not.toBe(data);
    const twice = backfillActiveState(once);
    expect(twice).toBe(once);
    // No record, a record of the wrong type, or an unrecognisable attention: untouched,
    // and left to the validator, which purges it.
    for (const value of [undefined, 7, null, [], { attention: "FOCUSED" }, {}]) {
      const input = value === undefined ? {} : { [KEY_ACTIVE]: value };
      expect(backfillActiveState(input)).toBe(input);
    }
  });

  it("an absence with no usable clock is left for the validator rather than guessed", () => {
    const broken = day09({ attention: "IDLE", attentionSince: "soon", lastSeenAt: null });
    const input = { [KEY_ACTIVE]: broken };
    expect(backfillActiveState(input)).toBe(input);
  });
});
