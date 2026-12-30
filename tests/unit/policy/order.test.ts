/**
 * ALERT_SPEC §2.1: the order of the checks is part of the contract.
 *
 * `not_active` → `muted` → `not_drifted` → `already_pending` → `episode_repeats` →
 * `cooldown` → `session_cap` → `hourly_cap`.
 *
 * The reason a user is told must not depend on which check happened to run first, so the
 * order is asserted and not merely implemented. The main test below builds one state that
 * satisfies **all eight** silence conditions at once and then relaxes them one at a time,
 * in order, asserting that the reported reason walks the list exactly. Any swap of two
 * adjacent checks fails it; so does any check that stops looking at the state.
 */
import { describe, expect, it } from "vitest";
import { decideAlert } from "../../../src/core/policy";
import type { SilenceReason } from "../../../src/core/policy";
import type { ActiveState } from "../../../src/core/types";
import { DAY15_CHANNELS, EPISODE, MIN, T0, ids, pending, prefs, state } from "./helpers";

const SPEC_ORDER: readonly SilenceReason[] = [
  "not_active",
  "muted",
  "not_drifted",
  "already_pending",
  "episode_repeats",
  "cooldown",
  "session_cap",
  "hourly_cap",
];

const NOW = T0 + 30 * MIN;
const P = prefs();

/** Every silence condition true at once, then each one switched off by `relax`. */
function allWrong(relax: number): ActiveState {
  const on = (i: number) => i >= relax;
  return state({
    ...(on(0) && { sessionState: "PAUSED" as const }),
    ...(on(2) ? { phase: "RECOVERING" as const } : { phase: "DRIFTED" as const }),
    ...(on(3) && { pending: pending() }),
    policy: {
      ...(on(1) && { mutedUntil: NOW + MIN }),
      repeatsByEpisode: on(4) ? { [EPISODE]: 3 } : {},
      ...(on(5) && { lastDeliveredAt: NOW - MIN }),
      sessionCount: on(6) ? P.maxPerSession : 0,
      deliveredAt: on(7) ? Array.from({ length: P.maxPerHour }, (_, i) => NOW - i * 1_000) : [],
    },
  });
}

const decide = (st: ActiveState) => decideAlert(st, P, NOW, { newId: ids().newId, channels: DAY15_CHANNELS });

describe("§2.1 the order of the checks", () => {
  it("reports each reason in the spec's order as the conditions are relaxed one at a time", () => {
    const seen: SilenceReason[] = [];
    for (let i = 0; i < SPEC_ORDER.length; i += 1) {
      const d = decide(allWrong(i));
      expect(d.kind, `step ${i}: expected a silence`).toBe("silent");
      if (d.kind === "silent") seen.push(d.reason);
    }
    expect(seen).toEqual(SPEC_ORDER);
  });

  it("delivers once every condition is relaxed, which proves the walk above ran out of reasons", () => {
    const d = decide(allWrong(SPEC_ORDER.length));
    expect(d.kind).toBe("deliver");
  });

  // The pairwise cases ALERT_SPEC calls out by name, each stated on its own so a failure
  // names the pair rather than a step number.
  it("a muted session reports `muted`, not a cap it is also over (§2.1's own example)", () => {
    const st = state({
      policy: {
        mutedUntil: NOW + MIN,
        sessionCount: P.maxPerSession,
        deliveredAt: [NOW, NOW - 1_000, NOW - 2_000, NOW - 3_000],
      },
    });
    expect(decide(st)).toEqual({ kind: "silent", reason: "muted" });
  });

  it("a paused session reports `not_active`, not `muted`", () => {
    const st = state({ sessionState: "PAUSED", policy: { mutedUntil: NOW + MIN } });
    expect(decide(st)).toEqual({ kind: "silent", reason: "not_active" });
  });

  it("a pending intervention reports `already_pending`, not the cooldown it is also inside", () => {
    const st = state({ pending: pending(), policy: { lastDeliveredAt: NOW - MIN } });
    expect(decide(st)).toEqual({ kind: "silent", reason: "already_pending" });
  });

  it("an episode out of repeats reports `episode_repeats`, not `session_cap`", () => {
    const st = state({
      policy: { repeatsByEpisode: { [EPISODE]: 3 }, sessionCount: P.maxPerSession },
    });
    expect(decide(st)).toEqual({ kind: "silent", reason: "episode_repeats" });
  });

  it("inside the cooldown and over both caps, the reason is `cooldown`", () => {
    const st = state({
      policy: {
        lastDeliveredAt: NOW - MIN,
        sessionCount: P.maxPerSession,
        deliveredAt: [NOW, NOW - 1_000, NOW - 2_000, NOW - 3_000],
      },
    });
    expect(decide(st)).toEqual({ kind: "silent", reason: "cooldown" });
  });

  it("over both caps at once, the reason is `session_cap`", () => {
    const st = state({
      policy: {
        sessionCount: P.maxPerSession,
        deliveredAt: [NOW, NOW - 1_000, NOW - 2_000, NOW - 3_000],
      },
    });
    expect(decide(st)).toEqual({ kind: "silent", reason: "session_cap" });
  });

  it("a session that is not drifted reports `not_drifted` even with an intervention pending", () => {
    const st = state({ phase: "ON_TASK", pending: pending() });
    expect(decide(st)).toEqual({ kind: "silent", reason: "not_drifted" });
  });
});
