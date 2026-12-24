// CLASSIFIER_SPEC §2, FR-C4: the topic context is a pure function of SessionConfig.
import { describe, expect, it } from "vitest";
import { buildTopicContext, type TopicPack } from "../../../src/core/classify";
import type { SessionConfig } from "../../../src/core/types";

const config = (over: Partial<SessionConfig> = {}): SessionConfig => ({
  taskLabel: "Study Pattern Recognition",
  objective: "Finish chapters 1-4",
  allowedHosts: ["youtube.com", "classroom.google.com"],
  keywords: ["pattern recognition"],
  mode: "gentle",
  ...over,
});

describe("buildTopicContext", () => {
  it("builds the vocabulary from label, objective, next step and keywords (FR-C4)", () => {
    const topic = buildTopicContext(
      config({ nextStep: "Re-read the chapter on clustering", keywords: ["k nearest neighbours"] }),
    );
    expect([...topic.vocabulary].sort()).toEqual(
      ["chapt", "cluster", "finish", "nearest", "neighbour", "pattern", "read", "recognition", "study"].sort(),
    );
  });

  it("is a pure function: the same config twice gives the same vocabulary", () => {
    const a = buildTopicContext(config());
    const b = buildTopicContext(config());
    expect([...a.vocabulary].sort()).toEqual([...b.vocabulary].sort());
    expect(a.phrases).toEqual(b.phrases);
    expect(a.mixedUse).toEqual(b.mixedUse);
  });

  it("keeps bare 1- and 2-digit numbers out of the vocabulary", () => {
    // "top 10" must stay matchable as a distraction phrase, but "read 20 pages" must not
    // make every title containing a 20 a confident RELEVANT (§1.1).
    expect(
      [...buildTopicContext(config({ taskLabel: "", keywords: [], objective: "Read 20 pages" })).vocabulary].sort(),
    ).toEqual(["page", "read"]);
    expect(buildTopicContext(config({ objective: "Finish chapters 1-4" })).vocabulary.has("4")).toBe(false);
  });

  it("keeps YEARS out of the vocabulary, and other 3- and 4-digit numbers in (D-041 R2)", () => {
    // "Finish the 2026 budget" must not make "Best Movies of 2026" relevant: a year is the
    // commonest 4-digit token in both a task description and an entertainment title.
    const years = buildTopicContext(config({ objective: "Finish the 2026 budget for 1999 and 2099" }));
    for (const year of ["1900", "1999", "2026", "2099"]) expect(years.vocabulary.has(year)).toBe(false);
    // Just outside the window, and other digit lengths, still count.
    const others = buildTopicContext(config({ objective: "Ship 1899 units of the 8086 and 2100 of the 501" }));
    for (const token of ["1899", "8086", "2100", "501"]) expect(others.vocabulary.has(token)).toBe(true);
    // A year inside a word is not a year token: "gpt4" and "win2000" are not dropped.
    expect(buildTopicContext(config({ objective: "Migrate win2000 hosts" })).vocabulary.has("win2000")).toBe(true);
  });

  it("makes a phrase from a multi-token keyword, and none from a single-token one", () => {
    expect(buildTopicContext(config({ keywords: ["pattern recognition", "clustering"] })).phrases).toEqual([
      ["pattern", "recognition"],
    ]);
  });

  it("de-duplicates phrases that tokenise the same way", () => {
    expect(buildTopicContext(config({ keywords: ["pattern recognition", "Patterns of recognition"] })).phrases).toEqual(
      [["pattern", "recognition"]],
    );
  });

  it("carries the mixedUse flag per allowed host, from the parser dictionary", () => {
    expect(buildTopicContext(config()).mixedUse).toEqual({ "youtube.com": true, "classroom.google.com": false });
  });

  it("a GENUINELY unknown allowed host is not mixed-use", () => {
    // Test finding 3: this used to say "not in the dictionary", which also covered a
    // subdomain of a known mixed-use host and documented D-041 M3's cause as intended.
    // Only the genuinely-unknown meaning is kept.
    expect(buildTopicContext(config({ allowedHosts: ["intranet.example.org"] })).mixedUse).toEqual({
      "intranet.example.org": false,
    });
  });

  it("a SUBDOMAIN of a dictionary host inherits its mixedUse flag (D-041 M3)", () => {
    // Resolved with the same suffix rule the classifier matches hosts with. Looking it up
    // exactly gave `false`, so step 5 fired and every title on it was a confident
    // RELEVANT — principle 1's silent failure, armed for whenever Day 13's panel lets
    // someone allow the host they are on.
    expect(
      buildTopicContext(config({ allowedHosts: ["music.youtube.com", "m.reddit.com", "sub.classroom.google.com"] }))
        .mixedUse,
    ).toEqual({ "music.youtube.com": true, "m.reddit.com": true, "sub.classroom.google.com": false });
  });

  it("adds a matched pack's terms, and nothing from an unmatched pack", () => {
    const packs: readonly TopicPack[] = [
      { id: "ml", aliases: ["pattern recognition"], terms: ["k nearest neighbours", "clustering"] },
      { id: "law", aliases: ["contract law"], terms: ["tort", "consideration"] },
    ];
    const topic = buildTopicContext(config(), packs);
    expect(topic.vocabulary.has("neighbour")).toBe(true);
    expect(topic.vocabulary.has("cluster")).toBe(true);
    expect(topic.vocabulary.has("tort")).toBe(false);
    expect(topic.vocabulary.has("consideration")).toBe(false);
  });

  it("a pack is selected by the session's OWN tokens, never by another pack's terms", () => {
    const packs: readonly TopicPack[] = [
      { id: "ml", aliases: ["pattern recognition"], terms: ["contract law"] },
      { id: "law", aliases: ["contract law"], terms: ["tort"] },
    ];
    expect(buildTopicContext(config(), packs).vocabulary.has("tort")).toBe(false);
  });

  it("is total: a malformed config yields an empty context instead of a throw", () => {
    const bad = { taskLabel: 7, objective: null, keywords: "not an array", allowedHosts: [1, "a.example"] };
    const topic = buildTopicContext(bad as unknown as SessionConfig);
    expect(topic.vocabulary.size).toBe(0);
    expect(topic.phrases).toEqual([]);
    expect(topic.mixedUse).toEqual({ "a.example": false });
    expect(() => buildTopicContext(undefined as unknown as SessionConfig)).not.toThrow();
  });
});
