// OBSERVATION_SPEC §9: the Day 09 preliminary classifier (§5.3 steps 1–3 only).
import { describe, expect, it } from "vitest";
import { classifyPreliminary } from "../../../src/core/observation";
import type { Observation } from "../../../src/core/observation";
import { REASON_CODES, RELEVANCE_CLASSES } from "../../../src/core/storage/validate";
import { T0 } from "./helpers";

const obs = (flags: Partial<Observation["flags"]>, host?: string): Observation => ({
  tabId: 1,
  at: T0,
  flags: { excluded: false, internal: false, placeholder: false, ephemeral: false, ...flags },
  ...(host !== undefined && { host }),
});

describe("classifyPreliminary", () => {
  it("step 1: excluded beats everything", () => {
    expect(classifyPreliminary(obs({ excluded: true, internal: true, placeholder: true }))).toEqual({
      class: "EXCLUDED",
      reason: "excluded",
    });
  });

  it("step 2: internal", () => {
    expect(classifyPreliminary(obs({ internal: true, placeholder: true }))).toEqual({
      class: "EXCLUDED",
      reason: "internal",
    });
  });

  it("a private window is UNCERTAIN / ephemeral, never a judgement", () => {
    expect(classifyPreliminary(obs({ ephemeral: true, placeholder: true }))).toEqual({
      class: "UNCERTAIN",
      reason: "ephemeral",
    });
  });

  it("step 3: a placeholder title", () => {
    expect(classifyPreliminary(obs({ placeholder: true }, "youtube.com"))).toEqual({
      class: "UNCERTAIN",
      reason: "placeholder",
    });
  });

  it("everything else is UNCERTAIN / unclassified (removed on Day 11)", () => {
    expect(classifyPreliminary(obs({}, "docs.example.com"))).toEqual({
      class: "UNCERTAIN",
      reason: "unclassified",
    });
    expect(REASON_CODES).toContain("unclassified");
  });

  it("never produces RELEVANT or LIKELY_IRRELEVANT on Day 09 (the safe default)", () => {
    const every: Observation[] = [];
    for (const excluded of [false, true]) {
      for (const internal of [false, true]) {
        for (const placeholder of [false, true]) {
          for (const ephemeral of [false, true]) {
            every.push(obs({ excluded, internal, placeholder, ephemeral }, "a.example"));
            every.push(obs({ excluded, internal, placeholder, ephemeral }));
          }
        }
      }
    }
    const classes = new Set(every.map((o) => classifyPreliminary(o).class));
    expect([...classes].sort()).toEqual(["EXCLUDED", "UNCERTAIN"]);
    expect(RELEVANCE_CLASSES).toContain("LIKELY_IRRELEVANT"); // the type still has it
    const reasons = new Set(every.map((o) => classifyPreliminary(o).reason));
    expect([...reasons].sort()).toEqual(["ephemeral", "excluded", "internal", "placeholder", "unclassified"]);
    expect([...reasons].every((r) => REASON_CODES.includes(r))).toBe(true);
  });
});
