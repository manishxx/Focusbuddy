// CLASSIFIER_SPEC §5: the one tokeniser. Everything that compares words goes through it.
import { describe, expect, it } from "vitest";
import {
  hasAllTokens,
  hasAnyPhrase,
  hasPhrase,
  hasToken,
  keepsLength,
  stem,
  TOKENISE_MAX_CHARS,
  tokenise,
  tokenSet,
} from "../../../src/core/classify";

describe("tokenise", () => {
  it("lowercases, splits on non-alphanumerics and keeps digits inside a word", () => {
    expect(tokenise("GPT4 and Pattern-Recognition (2026)")).toEqual(["gpt4", "pattern", "recognition", "2026"]);
  });

  it("applies Unicode NFKC, so full-width and ligature text matches plain text", () => {
    expect(tokenise("ＰＡＴＴＥＲＮ")).toEqual(tokenise("pattern"));
    expect(tokenise("ﬁnish")).toEqual(tokenise("finish"));
  });

  it("drops tokens shorter than 3 characters, and the stopword list", () => {
    expect(tokenise("a of the and for with report")).toEqual(["report"]);
    expect(tokenise("my ok go")).toEqual([]);
  });

  it("keeps a 2-digit number but not a 1-digit one (so 'top 10' can be a phrase)", () => {
    expect(tokenise("top 10")).toEqual(["top", "10"]);
    expect(tokenise("chapters 1-4")).toEqual(["chapt"]);
    expect(keepsLength("10")).toBe(true);
    expect(keepsLength("4")).toBe(false);
    expect(keepsLength("of")).toBe(false);
  });

  it("suffix-strips once, longest suffix first", () => {
    expect(stem("studies")).toBe("study");
    expect(stem("classes")).toBe("class");
    expect(stem("cats")).toBe("cat");
    expect(stem("class")).toBe("class"); // `s` never strips `ss`
    expect(stem("reading")).toBe("read");
    expect(stem("worked")).toBe("work");
    expect(stem("reader")).toBe("read");
    expect(stem("quickly")).toBe("quick");
    expect(stem("2026")).toBe("2026");
  });

  it("strips `-es` after a sibilant, so boxes/box and watches/watch meet (D-041 m2)", () => {
    // The suite asserted `-s` and `-ies` only, which is how the missing rule survived.
    const pairs: ReadonlyArray<readonly [string, string]> = [
      ["boxes", "box"],
      ["dishes", "dish"],
      ["watches", "watch"],
      ["churches", "church"],
      ["indexes", "index"],
      ["classes", "class"],
    ];
    for (const [plural, singular] of pairs) {
      expect(stem(plural), plural).toBe(stem(singular));
      expect(stem(plural), plural).toBe(singular);
    }
    expect(tokenise("Boxes and watches")).toEqual(["box", "watch"]);
  });

  it("does NOT strip `-es` where the `e` is part of the stem", () => {
    // A plain non-vowel guard would make "pages" → `pag` while "page" stays `page`, a new
    // singular/plural divergence — the very defect the rule exists to remove.
    const pairs: ReadonlyArray<readonly [string, string]> = [
      ["pages", "page"],
      ["names", "name"],
      ["notes", "note"],
      ["files", "file"],
    ];
    for (const [plural, singular] of pairs) {
      expect(stem(plural), plural).toBe(singular);
      expect(stem(plural), plural).toBe(stem(singular));
    }
  });

  it("a plural and its singular meet, which 'applied once' would not manage", () => {
    // "chapters" would take `s` and "chapter" would take `er`, so a keyword "chapter"
    // would never match a title "chapters". One plural rule plus one other rule fixes it.
    expect(stem("chapters")).toBe(stem("chapter"));
    expect(stem("computers")).toBe(stem("computer"));
    expect(stem("readers")).toBe(stem("reader"));
    expect(stem("workings")).toBe(stem("working"));
    expect(stem("chapter")).toBe("chapt");
  });

  it("keeps the ORIGINAL token when a strip would leave a stem under 3 characters (v1.3)", () => {
    // `bus` used to vanish: the `s` strip leaves `bu`, so a keyword the user typed
    // themselves matched nothing and every page about it fell to step 9 — the
    // interruption direction, from a word they chose.
    expect(tokenise("bus")).toEqual(["bus"]);
    expect(tokenise("buses")).toEqual(["bus"]);
    expect(tokenise("busing")).toEqual(["bus"]);
    expect(stem("bus")).toBe("bu"); // the stem itself is unchanged; tokenise keeps the word
    // Both directions, as one vocabulary and one title would see them.
    expect(hasToken(tokenise("The bus timetable"), tokenSet("buses"))).toBe(true);
    expect(hasToken(tokenise("Buses in the timetable"), tokenSet("bus"))).toBe(true);
    // Never "ty" and never "t": the short stem is not what gets kept.
    expect(tokenise("ties")).toEqual(["ties"]);
    expect(tokenise("ring")).toEqual(["ring"]);
    expect(tokenise("patterns and ties")).toEqual(["pattern", "ties"]);
  });

  it("a genuinely short token is still dropped — the rule only rescues a strip", () => {
    // The control: the ≥3-character rule on the RAW token is untouched, so nothing under
    // three characters is kept by the back door, and the stopword list still applies.
    expect(tokenise("my ok go is at an")).toEqual([]);
    expect(tokenise("a of the and for with report")).toEqual(["report"]);
    expect(tokenise("4")).toEqual([]);
    expect(tokenise("10")).toEqual(["10"]); // the 2-digit exception is the only one
  });

  it("the accepted residue: a collapsing word and its plural do not meet, but neither is wrong", () => {
    // Each of these produced NO token at all before v1.3, so this is strictly more
    // matching than before — a missed match in a rare shape, never a wrong one.
    for (const [singular, plural] of [
      ["tie", "ties"],
      ["ring", "rings"],
      ["bed", "beds"],
      ["tier", "tiers"],
    ] as ReadonlyArray<readonly [string, string]>) {
      expect(tokenise(singular), singular).toEqual([singular]);
      expect(tokenise(plural), plural).toEqual([plural]);
      expect(tokenise(singular)).not.toEqual(tokenise(plural));
    }
  });

  it("keeping the original cannot merge two different words (no false merge)", () => {
    // The kept token is the literal word, so a collision needs equal literals or another
    // word whose stem IS that literal — the intended merge. Nothing is shortened, so no
    // pair that the stems kept apart is brought together.
    const words = ["bus", "buses", "busing", "bed", "beds", "ring", "rings", "tie", "ties", "gas", "gases"];
    const byToken = new Map<string, Set<string>>();
    for (const word of words) {
      for (const token of tokenise(word)) {
        const group = byToken.get(token) ?? new Set<string>();
        group.add(word);
        byToken.set(token, group);
      }
    }
    // Every group is a word with its own inflections, never two unrelated words.
    expect([...byToken.entries()].map(([t, g]) => [t, [...g].sort()]).sort()).toEqual([
      ["bed", ["bed"]],
      ["beds", ["beds"]],
      ["bus", ["bus", "buses", "busing"]],
      ["gas", ["gas", "gases"]],
      ["ring", ["ring"]],
      ["rings", ["rings"]],
      ["tie", ["tie"]],
      ["ties", ["ties"]],
    ]);
  });

  it("stems plural and singular to the same token in both directions", () => {
    expect(tokenise("patterns")).toEqual(tokenise("pattern"));
    expect(tokenise("studies")).toEqual(tokenise("study"));
  });

  it("is total: emoji, 10,000 characters, lone surrogates and non-strings never throw", () => {
    expect(() => tokenise("🙂🙃👍")).not.toThrow();
    expect(tokenise("🙂🙃👍")).toEqual([]);
    const long = "pattern ".repeat(5_000);
    expect(tokenise(long).length).toBeGreaterThan(0);
    expect(tokenise("a".repeat(30_000))[0]?.length).toBe(TOKENISE_MAX_CHARS);
    expect(() => tokenise("\uD800 lone \uDFFF surrogate")).not.toThrow();
    expect(tokenise("\uD800 lone \uDFFF surrogate")).toEqual(["lone", "surrogate"]);
    expect(tokenise(undefined)).toEqual([]);
    expect(tokenise(42)).toEqual([]);
    expect(tokenise({ title: "x" })).toEqual([]);
    expect(tokenise("")).toEqual([]);
  });
});

describe("matching", () => {
  it("matches a whole stemmed token, never a substring", () => {
    const vocabulary = new Set(["cart", "ai"]);
    expect(hasToken(tokenise("Descartes and the method"), vocabulary)).toBe(false);
    expect(hasToken(tokenise("He said nothing"), vocabulary)).toBe(false);
    expect(hasToken(tokenise("Shopping cart design"), vocabulary)).toBe(true);
  });

  it("matches a phrase as a run of consecutive tokens only", () => {
    const tokens = tokenise("An introduction to pattern recognition");
    expect(hasPhrase(tokens, ["pattern", "recognition"])).toBe(true);
    expect(hasPhrase(tokens, ["recognition", "pattern"])).toBe(false);
    expect(hasPhrase(tokenise("pattern of recognition"), ["pattern", "recognition"])).toBe(true); // "of" is dropped
    expect(hasPhrase(tokenise("pattern matching and face recognition"), ["pattern", "recognition"])).toBe(false);
    expect(hasPhrase(tokens, [])).toBe(false);
    expect(hasPhrase(["one"], ["one", "two"])).toBe(false);
    expect(
      hasAnyPhrase(tokens, [
        ["no", "match"],
        ["pattern", "recognition"],
      ]),
    ).toBe(true);
    expect(hasAnyPhrase(tokens, [["no", "match"]])).toBe(false);
  });

  it("hasAllTokens ignores order and rejects an empty phrase (pack aliases)", () => {
    const tokens = tokenSet("machine learning with python");
    expect(hasAllTokens(tokenise("learning machine"), tokens)).toBe(true);
    expect(hasAllTokens(tokenise("machine vision"), tokens)).toBe(false);
    expect(hasAllTokens([], tokens)).toBe(false);
  });
});
