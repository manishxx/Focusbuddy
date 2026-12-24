// CLASSIFIER_SPEC §6, D-039: the pack format, the empty registry and the size budget.
import { describe, expect, it } from "vitest";
import {
  PACK_REGISTRY_BYTE_LIMIT,
  PACK_TERM_LIMIT,
  packRegistryErrors,
  registryBytes,
  selectPacks,
  TOPIC_PACKS,
  tokenSet,
  utf8Length,
  type TopicPack,
} from "../../../src/core/classify";

const pack = (over: Partial<TopicPack> = {}): TopicPack => ({
  id: "ml",
  aliases: ["machine learning", "pattern recognition"],
  terms: ["gradient descent", "overfitting"],
  ...over,
});

describe("the V1 registry", () => {
  it("is empty on purpose (D-039): a wrong term is a confident wrong RELEVANT", () => {
    expect(TOPIC_PACKS).toEqual([]);
    expect(Object.isFrozen(TOPIC_PACKS)).toBe(true);
  });

  it("passes its own budget", () => {
    expect(packRegistryErrors()).toEqual([]);
    expect(registryBytes()).toBeLessThanOrEqual(PACK_REGISTRY_BYTE_LIMIT);
  });
});

describe("the size budget, as a rule and not as a comment", () => {
  it("accepts a pack at the term limit and rejects one over it", () => {
    const terms = Array.from({ length: PACK_TERM_LIMIT }, (_, i) => `term${i}`);
    expect(packRegistryErrors([pack({ terms })])).toEqual([]);
    expect(packRegistryErrors([pack({ terms: [...terms, "one too many"] })])).toEqual(["pack:too_many_terms:ml"]);
  });

  it("rejects a registry over 20 KB uncompressed", () => {
    const fat = Array.from({ length: 40 }, (_, i) =>
      pack({ id: `p${i}`, terms: Array.from({ length: 50 }, (_, j) => `a-long-enough-term-${j}`) }),
    );
    expect(registryBytes(fat)).toBeGreaterThan(PACK_REGISTRY_BYTE_LIMIT);
    expect(packRegistryErrors(fat)).toContain("registry:too_large");
  });

  it("rejects a missing id, a duplicate id and a pack with no aliases", () => {
    expect(packRegistryErrors([pack({ id: "" })])).toContain("pack:empty_id");
    expect(packRegistryErrors([pack(), pack()])).toContain("pack:duplicate_id:ml");
    expect(packRegistryErrors([pack({ aliases: [] })])).toContain("pack:no_aliases:ml");
  });

  it("measures UTF-8 bytes, not UTF-16 code units", () => {
    expect(utf8Length("abc")).toBe(3);
    expect(utf8Length("é")).toBe(2);
    expect(utf8Length("中")).toBe(3);
    expect(utf8Length("🙂")).toBe(4);
  });
});

describe("the selection rule", () => {
  it("selects a pack when a multi-token alias is fully present in the session's tokens", () => {
    expect(selectPacks(tokenSet("Study Pattern Recognition"), [pack()]).map((p) => p.id)).toEqual(["ml"]);
  });

  it("order within the alias does not matter (the session's tokens are a set)", () => {
    expect(selectPacks(tokenSet("recognition of patterns"), [pack()]).map((p) => p.id)).toEqual(["ml"]);
  });

  it("does not select on a partial alias", () => {
    expect(selectPacks(tokenSet("Study patterns in poetry"), [pack()])).toEqual([]);
    expect(selectPacks(tokenSet("Machine shop safety"), [pack()])).toEqual([]);
  });

  it("selects on any one alias, and selects a pack at most once", () => {
    expect(selectPacks(tokenSet("machine learning and pattern recognition"), [pack()]).map((p) => p.id)).toEqual([
      "ml",
    ]);
  });

  it("an alias the tokeniser empties selects nothing", () => {
    expect(selectPacks(tokenSet("the and of"), [pack({ aliases: ["of the"] })])).toEqual([]);
  });

  it("the empty registry selects nothing for any session", () => {
    expect(selectPacks(tokenSet("Study Pattern Recognition"))).toEqual([]);
  });
});
