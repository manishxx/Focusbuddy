// CLASSIFIER_SPEC §7: the distraction phrase and host data, tested in isolation.
import { describe, expect, it } from "vitest";
import {
  COMMON_TITLE_WORDS,
  DISTRACTION_HOSTS,
  DISTRACTION_PHRASES,
  DISTRACTION_PHRASE_TOKENS,
  isDistractionHost,
  matchesDistractionPhrase,
  phraseAuthoringErrors,
  STRONG_DISTRACTION_PHRASES,
  STRONG_PHRASE_TOKENS,
  WEAK_DISTRACTION_PHRASES,
  WEAK_PHRASE_TOKENS,
} from "../../../src/core/classify";
import { tokenise } from "../../../src/core/classify";
import { SENSITIVE_HOSTS } from "../../../src/core/exclusions/sensitive";
import { normaliseHost } from "../../../src/core/host";

describe("the authoring rule (D-033 applied to a new list)", () => {
  it("rejects the three bare forms whose stems are ordinary words (D-041 M1)", () => {
    // The rule is supposed to be what stops these, not a reviewer: `trailer` stems to
    // `trail`, `unboxing` to `unbox`, `bloopers` to `bloop`, and all three are in
    // COMMON_TITLE_WORDS for that reason.
    expect(phraseAuthoringErrors(["trailer"])).toEqual(["phrase:single_common_word:trailer"]);
    expect(phraseAuthoringErrors(["unboxing"])).toEqual(["phrase:single_common_word:unboxing"]);
    expect(phraseAuthoringErrors(["bloopers"])).toEqual(["phrase:single_common_word:bloopers"]);
    // The multi-token forms that replaced them are fine.
    expect(phraseAuthoringErrors(["official trailer", "unboxing video"])).toEqual([]);
  });

  it("rejects the single common words the spec names as banned", () => {
    expect(phraseAuthoringErrors(["goals"])).toEqual(["phrase:single_common_word:goals"]);
    expect(phraseAuthoringErrors(["match"])).toEqual(["phrase:single_common_word:match"]);
    expect(phraseAuthoringErrors(["live"])).toEqual(["phrase:single_common_word:live"]);
    expect(phraseAuthoringErrors(["highlights"])).toEqual(["phrase:single_common_word:highlights"]);
  });

  it("accepts a multi-token phrase built from those same words", () => {
    expect(phraseAuthoringErrors(["match highlights", "live stream"])).toEqual([]);
  });

  it("rejects a phrase that tokenises to nothing, and a duplicate", () => {
    expect(phraseAuthoringErrors(["of the"])).toEqual(["phrase:empty:of the"]);
    expect(phraseAuthoringErrors(["funny moments", "funny moment"])).toEqual(["phrase:duplicate:funny moment"]);
  });

  it("the shipped list obeys it, tier by tier", () => {
    expect(phraseAuthoringErrors()).toEqual([]);
    expect(phraseAuthoringErrors(DISTRACTION_PHRASES)).toEqual([]);
    expect(phraseAuthoringErrors(STRONG_DISTRACTION_PHRASES)).toEqual([]);
    expect(phraseAuthoringErrors(WEAK_DISTRACTION_PHRASES)).toEqual([]);
  });

  it("`gossip` is gone outright, not weakened (gossip protocol is distributed systems)", () => {
    expect(DISTRACTION_PHRASES).not.toContain("gossip");
    expect(matchesDistractionPhrase(tokenise("Gossip protocol"), true)).toBe(false);
  });

  it("no shipped single-token phrase is a common title word", () => {
    const singles = DISTRACTION_PHRASE_TOKENS.filter((p) => p.length === 1).map((p) => p[0] as string);
    expect(singles.length).toBeGreaterThan(0);
    expect(singles.filter((t) => COMMON_TITLE_WORDS.has(t))).toEqual([]);
  });

  it("bare 'highlights' and bare 'reaction' are NOT in the list: they fire on study pages", () => {
    // "highlighting" and "highlights" share the stem; "reaction" is chemistry as often as
    // it is YouTube. A wrong LIKELY_IRRELEVANT interrupts someone who was working (§1.2).
    expect(matchesDistractionPhrase(tokenise("Syntax highlighting in VS Code"))).toBe(false);
    expect(matchesDistractionPhrase(tokenise("Highlights of the paper"))).toBe(false);
    expect(matchesDistractionPhrase(tokenise("Reaction kinetics, lecture 4"))).toBe(false);
    expect(matchesDistractionPhrase(tokenise("Pattern matching in Rust"))).toBe(false);
    expect(matchesDistractionPhrase(tokenise("Live reload with Vite"))).toBe(false);
    expect(matchesDistractionPhrase(tokenise("OKR goals for Q1"))).toBe(false);
  });
});

describe("matchesDistractionPhrase: the strong tier fires anywhere", () => {
  it.each([
    ["Funny Moments Compilation", true],
    ["Official Trailer (2026)", true],
    ["Unboxing video: the new laptop", true],
    ["Try Not To Laugh Challenge", true],
    ["Manchester derby: match highlights", true],
    ["ASMR for studying", true],
    ["Gameplay walkthrough, part 3", true],
    ["K Nearest Neighbors Explained", false],
    ["Pattern Recognition, chapter 1", false],
    ["Introduction to compilation units", false],
  ])("%s → %s (off a distraction host)", (title, expected) => {
    expect(matchesDistractionPhrase(tokenise(title), false)).toBe(expected);
  });

  it("a phrase must be a consecutive run", () => {
    expect(matchesDistractionPhrase(tokenise("Moments that were funny"), true)).toBe(false);
  });
});

describe("the weak tier fires only on a distraction host (D-041 M2)", () => {
  // Each of these is work on the left and entertainment on the right; the host is the
  // only thing that tells them apart, which is what the tier split is for.
  it.each([
    ["Top 10 Football Goals", "OWASP Top 10"],
    ["Full match: the 2026 final", "Full match (regular expressions)"],
    ["Let's Play Minecraft, episode 4", "Let play resume after a disconnect"],
    ["Behind the scenes of the finale", "Behind the scenes of the compiler"],
    ["Live stream: season opener", "Live stream ingestion with Kafka"],
    ["Music video of the year", "Music video codecs compared"],
    ["Montage of the best plays", "Montage (film editing)"],
  ])("%s / %s", (entertainment, work) => {
    // On a distraction host the weak tier is licensed, so BOTH match: the host is the
    // evidence, and that is the accepted cost of keeping PRD Scenario C working.
    expect(matchesDistractionPhrase(tokenise(entertainment), true)).toBe(true);
    // Off one, neither does — which is the half that was wrong before D-041.
    expect(matchesDistractionPhrase(tokenise(entertainment), false)).toBe(false);
    expect(matchesDistractionPhrase(tokenise(work), false)).toBe(false);
  });

  it("the two tiers are disjoint and both are non-empty", () => {
    const strong = new Set(STRONG_PHRASE_TOKENS.map((p) => p.join(" ")));
    const weak = WEAK_PHRASE_TOKENS.map((p) => p.join(" "));
    expect(STRONG_PHRASE_TOKENS.length).toBeGreaterThan(0);
    expect(weak.length).toBeGreaterThan(0);
    expect(weak.filter((p) => strong.has(p))).toEqual([]);
    expect(DISTRACTION_PHRASE_TOKENS.length).toBe(STRONG_PHRASE_TOKENS.length + weak.length);
  });
});

describe("negative cases for every shipped SINGLE-token phrase (test finding 1)", () => {
  // The suite used to assert only that a phrase fires. That is how bare `trailer`
  // survived: nothing asserted where it must NOT fire. One real title per single-token
  // phrase, on a distraction host (the most permissive setting there is).
  // `onDistractionHost` is the most permissive setting the title can be judged under, so
  // a title asserted with `true` is one no tier may ever fire on. A weak-tier title is
  // asserted with `false`, because the host gate is exactly what saves it (D-041 M2).
  it.each([
    ["Audit trail - Wikipedia", "trailer", true],
    ["Trailing stop orders explained", "trailer", true],
    ["Boxing and unboxing in C#", "unboxing", true],
    ["Gossip protocol", "gossip", true],
    ["Bloop: a deep-sea sound", "bloopers", true],
    ["Prankster, a study in pseudonyms", "prank", true],
    ["Vlogging platforms compared", "vlog", true],

    ["Full match (regular expressions)", "full match", false],
    ["OWASP Top 10 for 2026", "top 10", false],
    ["Let play resume after a disconnect", "let's play", false],
    ["Montage (film editing)", "montage", false],
    ["Gameplayer ergonomics", "gameplay", false],
    ["Celebrity endorsement and consumer trust", "celebrity", false],
    ["Sitcom laughter tracks: a study", "sitcom", false],
  ])("%s does not fire (the dropped or weakened %s)", (title, _phrase, onDistractionHost) => {
    expect(matchesDistractionPhrase(tokenise(title), onDistractionHost)).toBe(false);
  });

  it("each weak-tier negative case WOULD fire if the tier were strong (so none is vacuous)", () => {
    // Without this, a work title that simply contains no phrase token would look like
    // evidence for the host gate while proving nothing about it.
    for (const title of [
      "Full match (regular expressions)",
      "OWASP Top 10 for 2026",
      "Let play resume after a disconnect",
      "Montage (film editing)",
      "Celebrity endorsement and consumer trust",
      "Sitcom laughter tracks: a study",
      "Gameplayer ergonomics",
    ]) {
      expect(matchesDistractionPhrase(tokenise(title), true), title).toBe(true);
    }
  });

  it("every single-token phrase that IS shipped has a negative case above", () => {
    // Keeps this list honest: a new single-token phrase fails here until someone writes
    // the title it must not fire on.
    const singles = [...STRONG_PHRASE_TOKENS, ...WEAK_PHRASE_TOKENS]
      .filter((p) => p.length === 1)
      .map((p) => p[0] as string);
    expect(singles.sort()).toEqual([
      "asmr",
      "celebrity",
      "gameplay",
      "meme",
      "montage",
      "prank",
      "sitcom",
      "speedrun",
      "vlog",
    ]);
  });
});

describe("isDistractionHost", () => {
  it.each([
    ["youtube.com", true],
    ["m.youtube.com", true],
    ["music.youtube.com", true],
    ["old.reddit.com", true],
    ["notyoutube.com", false],
    ["youtube.com.example.org", false],
    ["classroom.google.com", false],
    ["vimeo.com", false],
    ["", false],
  ])("%s → %s", (host, expected) => {
    expect(isDistractionHost(host)).toBe(expected);
  });

  it("every host is already normalised, so an observed host can match it", () => {
    for (const host of DISTRACTION_HOSTS) expect(normaliseHost(host)).toBe(host);
  });

  it("no distraction host is also a sensitive host (exclusion would win anyway, step 1)", () => {
    expect(DISTRACTION_HOSTS.filter((h) => SENSITIVE_HOSTS.includes(h))).toEqual([]);
  });
});
