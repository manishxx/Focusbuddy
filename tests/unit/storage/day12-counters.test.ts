// DRIFT_SPEC §5 / D-044: the two Day 12 counters are **optional**, so an `ActiveState`
// written by the Day 11 build stays valid with no migration and no live session to
// destroy — D-036's M4 answered in the design rather than in review. The fixture is the
// shape that build wrote and validated, captured from
// `git show 5b398ab:tests/unit/storage/fixtures.ts`.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildSessionRecord } from "../../../src/core/session/summary";
import { validateActiveState } from "../../../src/core/storage/validate";
import type { ActiveState } from "../../../src/core/types";

function day11(over: Record<string, unknown> = {}): Record<string, unknown> {
  const path = fileURLToPath(new URL("./fixtures/day11-active.json", import.meta.url));
  return { ...(JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>), ...over };
}

const errorsOf = (v: unknown): string[] => {
  const r = validateActiveState(v);
  return r.ok ? [] : r.errors;
};

describe("a Day 11 ActiveState still validates", () => {
  it("passes untouched, with neither counter present", () => {
    const record = day11();
    expect(errorsOf(record)).toEqual([]);
    const r = validateActiveState(record);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect("driftEpisodes" in r.value).toBe(false);
    expect("recoveries" in r.value).toBe(false);
    // Nothing else moved either: the validator returns the same record.
    expect(r.value).toEqual(record);
  });

  it("and its summary reads the absent counters as 0 (§5)", () => {
    const r = validateActiveState(day11());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const rec = buildSessionRecord(r.value, "user_stop", 61_000, []);
    expect(rec.summary.driftEpisodes).toBe(0);
    expect(rec.summary.recoveries).toBe(0);
  });

  it("accepts the counters when they are there, and keeps them", () => {
    const r = validateActiveState(day11({ driftEpisodes: 2, recoveries: 1 }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.driftEpisodes).toBe(2);
    expect(r.value.recoveries).toBe(1);
  });

  it("rejects a counter that is not a whole number at or above zero", () => {
    expect(errorsOf(day11({ driftEpisodes: -1 }))).toContain("active.driftEpisodes:below_min");
    expect(errorsOf(day11({ recoveries: 1.5 }))).toContain("active.recoveries:not_integer");
    expect(errorsOf(day11({ driftEpisodes: "2" }))).toContain("active.driftEpisodes:not_finite_number");
  });

  it("a record from this build round-trips through the validator", () => {
    const current = day11({ driftEpisodes: 1, recoveries: 1 }) as unknown as ActiveState;
    const r = validateActiveState(current);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toEqual(current);
  });
});
