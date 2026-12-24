// FR-C7 / AC-03 / AC-22: the labelled fixture suite — 45 examples, each with the expected
// class AND reason, covering PRD Scenarios A–F.
//
// The session is the PRD §3 reference one ("finish the first four chapters of Pattern
// Recognition", allowing claude.ai, classroom.google.com, scholar.google.com and
// youtube.com) unless a row names another.
import { describe, expect, it } from "vitest";
import { classifyPage } from "../../../src/core/classify";
import { reduceSession } from "../../../src/core/session/reducer";
import type { Override, RelevanceClass, ReasonCode } from "../../../src/core/types";
import { cmd, ctx as reduceCtx, T0 as SESSION_T0 } from "../session/helpers";
import { obs, REFERENCE_DRAFT, state, topicOf, T0 } from "./helpers";

type Fixture = {
  id: string;
  /** PRD §3 scenario, or "—" for a rule the scenarios do not reach. */
  scenario: "A" | "B" | "C" | "D" | "E" | "F" | "—";
  what: string;
  host?: string;
  title?: string;
  noVolatile?: boolean;
  flags?: { excluded?: boolean; internal?: boolean; placeholder?: boolean; ephemeral?: boolean };
  draft?: Record<string, unknown>;
  overrides?: readonly Override[];
  class: RelevanceClass;
  reason: ReasonCode;
  confidence: "high" | "low";
};

const FOOTBALL = { ...REFERENCE_DRAFT, taskLabel: "Study football tactics", keywords: ["football"] };
const CART = { ...REFERENCE_DRAFT, taskLabel: "Shopping cart checkout flow", keywords: ["cart"], allowedHosts: [] };
const SHORT = { ...REFERENCE_DRAFT, taskLabel: "Study AI", keywords: ["ai"], allowedHosts: [] };

const FIXTURES: readonly Fixture[] = [
  // ---- Scenario A: on-task material on an allowed site ----
  {
    id: "A1",
    scenario: "A",
    what: "Google Classroom doc about the topic",
    host: "classroom.google.com",
    title: "Pattern Recognition — Chapter 1",
    class: "RELEVANT",
    reason: "allowed_host",
    confidence: "high",
  },
  {
    id: "A2",
    scenario: "A",
    what: "Google Scholar results",
    host: "scholar.google.com",
    title: "pattern recognition - Google Scholar",
    class: "RELEVANT",
    reason: "allowed_host",
    confidence: "high",
  },
  {
    id: "A3",
    scenario: "A",
    what: "Claude, with a title that says nothing about the topic",
    host: "claude.ai",
    title: "New chat",
    class: "RELEVANT",
    reason: "allowed_host",
    confidence: "high",
  },
  {
    id: "A4",
    scenario: "A",
    what: "a subdomain of an allowed host",
    host: "sub.classroom.google.com",
    title: "Course materials",
    class: "RELEVANT",
    reason: "allowed_host",
    confidence: "high",
  },
  {
    id: "A5",
    scenario: "A",
    what: "on-topic page on a host nobody allowed",
    host: "docs.example.com",
    title: "Pattern Recognition notes",
    class: "RELEVANT",
    reason: "keyword",
    confidence: "high",
  },
  {
    id: "A6",
    scenario: "A",
    what: "Wikipedia on the topic, not on the allowlist",
    host: "en.wikipedia.org",
    title: "Pattern recognition",
    class: "RELEVANT",
    reason: "keyword",
    confidence: "high",
  },
  {
    id: "A7",
    scenario: "A",
    what: "the objective's own words",
    host: "notes.example",
    title: "Finishing the chapters",
    class: "RELEVANT",
    reason: "keyword",
    confidence: "high",
  },

  // ---- Scenario B: a mixed-use allowed host; the title decides (FR-C3, AC-22) ----
  {
    id: "B1",
    scenario: "B",
    what: "YouTube, on-topic by vocabulary",
    host: "youtube.com",
    title: "Pattern recognition explained visually",
    class: "RELEVANT",
    reason: "keyword",
    confidence: "high",
  },
  {
    id: "B2",
    scenario: "B",
    what: "the PRD's known limit: related but unrecognisable",
    host: "youtube.com",
    title: "K Nearest Neighbors Explained",
    class: "UNCERTAIN",
    reason: "mixed_use_no_match",
    confidence: "high",
  },
  {
    id: "B3",
    scenario: "B",
    what: "YouTube music, nothing recognised",
    host: "music.youtube.com",
    title: "Lo-fi beats to relax",
    class: "UNCERTAIN",
    reason: "mixed_use_no_match",
    confidence: "high",
  },
  {
    id: "B4",
    scenario: "B",
    what: "mobile YouTube, nothing recognised",
    host: "m.youtube.com",
    title: "Kernel methods, part two",
    class: "UNCERTAIN",
    reason: "mixed_use_no_match",
    confidence: "high",
  },
  {
    id: "B5",
    scenario: "B",
    what: "a YouTube lecture naming a chapter",
    host: "youtube.com",
    title: "Chapters 1 to 4, a walk through",
    class: "RELEVANT",
    reason: "keyword",
    confidence: "high",
  },

  // ---- Scenario C: drift ----
  {
    id: "C1",
    scenario: "C",
    what: "the PRD's own drift title",
    host: "youtube.com",
    title: "Top 10 Football Goals",
    class: "LIKELY_IRRELEVANT",
    reason: "distraction_rule",
    confidence: "high",
  },
  {
    id: "C2",
    scenario: "C",
    what: "clip culture on the allowed mixed-use host",
    host: "youtube.com",
    title: "Funny moments compilation",
    class: "LIKELY_IRRELEVANT",
    reason: "distraction_rule",
    confidence: "high",
  },
  {
    id: "C3",
    scenario: "C",
    what: "a promo clip",
    host: "youtube.com",
    title: "Official Trailer (2026)",
    class: "LIKELY_IRRELEVANT",
    reason: "distraction_rule",
    confidence: "high",
  },
  {
    id: "C4",
    scenario: "C",
    what: "a streaming service nobody allowed",
    host: "netflix.com",
    title: "Stranger Things",
    class: "LIKELY_IRRELEVANT",
    reason: "distraction_rule",
    confidence: "high",
  },
  {
    id: "C5",
    scenario: "C",
    what: "a social host nobody allowed",
    host: "www.instagram.com",
    title: "Instagram photos",
    class: "LIKELY_IRRELEVANT",
    reason: "distraction_rule",
    confidence: "high",
  },
  {
    id: "C6",
    scenario: "C",
    what: "game streaming nobody allowed",
    host: "twitch.tv",
    title: "someone playing",
    class: "LIKELY_IRRELEVANT",
    reason: "distraction_rule",
    confidence: "high",
  },
  {
    id: "C7",
    scenario: "C",
    what: "an ordinary host with a STRONG entertainment phrase",
    host: "blog.example",
    title: "Unboxing video: the new laptop",
    class: "LIKELY_IRRELEVANT",
    reason: "distraction_rule",
    confidence: "high",
  },
  {
    id: "C8",
    scenario: "C",
    what: "a host nobody allowed and nothing recognised",
    host: "news.ycombinator.com",
    title: "Hacker News",
    class: "LIKELY_IRRELEVANT",
    reason: "not_allowed_no_match",
    confidence: "low",
  },
  {
    id: "C9",
    scenario: "C",
    what: "an off-topic Wikipedia page",
    host: "en.wikipedia.org",
    title: "List of sovereign states",
    class: "LIKELY_IRRELEVANT",
    reason: "not_allowed_no_match",
    confidence: "low",
  },
  {
    id: "C10",
    scenario: "C",
    what: "an IP literal nobody allowed",
    host: "192.168.0.1",
    title: "Router admin",
    class: "LIKELY_IRRELEVANT",
    reason: "not_allowed_no_match",
    confidence: "low",
  },

  // ---- Scenario D: still drifting, the nudge ignored ----
  {
    id: "D1",
    scenario: "D",
    what: "the next video in the same vein",
    host: "youtube.com",
    title: "Top 20 Goals of the season",
    class: "LIKELY_IRRELEVANT",
    reason: "distraction_rule",
    confidence: "high",
  },
  {
    id: "D2",
    scenario: "D",
    what: "a let's-play",
    host: "youtube.com",
    title: "Let's Play, episode 4",
    class: "LIKELY_IRRELEVANT",
    reason: "distraction_rule",
    confidence: "high",
  },
  {
    id: "D3",
    scenario: "D",
    what: "scrolling a feed nobody allowed",
    host: "old.reddit.com",
    title: "r/all",
    class: "LIKELY_IRRELEVANT",
    reason: "distraction_rule",
    confidence: "high",
  },

  // ---- Scenario E: recovery ----
  {
    id: "E1",
    scenario: "E",
    what: "back to the course",
    host: "classroom.google.com",
    title: "Pattern Recognition — Chapter 2",
    class: "RELEVANT",
    reason: "allowed_host",
    confidence: "high",
  },
  {
    id: "E2",
    scenario: "E",
    what: "back to a topic video on YouTube",
    host: "youtube.com",
    title: "Pattern recognition, lecture 3",
    class: "RELEVANT",
    reason: "keyword",
    confidence: "high",
  },
  {
    id: "E3",
    scenario: "E",
    what: "back to the assistant",
    host: "claude.ai",
    title: "Pattern Recognition questions",
    class: "RELEVANT",
    reason: "allowed_host",
    confidence: "high",
  },

  // ---- neutral: nothing to judge ----
  {
    id: "N1",
    scenario: "—",
    what: "a sensitive page: no host, no title, no judgement",
    noVolatile: true,
    flags: { excluded: true },
    class: "EXCLUDED",
    reason: "excluded",
    confidence: "high",
  },
  {
    id: "N2",
    scenario: "—",
    what: "our own page or a chrome:// page",
    noVolatile: true,
    flags: { internal: true },
    class: "EXCLUDED",
    reason: "internal",
    confidence: "high",
  },
  {
    id: "N3",
    scenario: "—",
    what: "a private window (FR-M5)",
    noVolatile: true,
    flags: { ephemeral: true },
    class: "UNCERTAIN",
    reason: "ephemeral",
    confidence: "high",
  },
  {
    id: "N4",
    scenario: "—",
    what: "a placeholder title on an allowed host (FR-M9)",
    host: "youtube.com",
    title: "YouTube",
    flags: { placeholder: true },
    class: "UNCERTAIN",
    reason: "placeholder",
    confidence: "high",
  },
  {
    id: "N5",
    scenario: "—",
    what: "an empty title",
    host: "classroom.google.com",
    title: "",
    class: "UNCERTAIN",
    reason: "placeholder",
    confidence: "high",
  },
  {
    id: "N6",
    scenario: "—",
    what: "no title at all",
    host: "classroom.google.com",
    noVolatile: true,
    class: "UNCERTAIN",
    reason: "placeholder",
    confidence: "high",
  },
  {
    id: "N7",
    scenario: "—",
    what: "no host at all",
    title: "Pattern Recognition",
    class: "UNCERTAIN",
    reason: "placeholder",
    confidence: "high",
  },

  // ---- overrides (step 4) ----
  {
    id: "O1",
    scenario: "—",
    what: "the user vouched for this page on a distraction host",
    host: "netflix.com",
    title: "COURSE: thermodynamics",
    overrides: [{ host: "netflix.com", titleSubstring: "Course", createdAt: T0 }],
    class: "RELEVANT",
    reason: "override",
    confidence: "high",
  },
  {
    id: "O2",
    scenario: "—",
    what: "the override's substring does not occur",
    host: "netflix.com",
    title: "Stranger Things",
    overrides: [{ host: "netflix.com", titleSubstring: "Course", createdAt: T0 }],
    class: "LIKELY_IRRELEVANT",
    reason: "distraction_rule",
    confidence: "high",
  },
  {
    id: "O3",
    scenario: "—",
    what: "a whole-host override",
    host: "news.ycombinator.com",
    title: "Anything",
    overrides: [{ host: "news.ycombinator.com", createdAt: T0 }],
    class: "RELEVANT",
    reason: "override",
    confidence: "high",
  },
  {
    id: "O4",
    scenario: "—",
    what: "exclusion beats an override (OBSERVATION_SPEC §3.2)",
    noVolatile: true,
    flags: { excluded: true },
    overrides: [{ host: "bank.example", createdAt: T0 }],
    class: "EXCLUDED",
    reason: "excluded",
    confidence: "high",
  },

  // ---- matching rules (§5) ----
  {
    id: "M1",
    scenario: "—",
    what: "'cart' must not match 'Descartes'",
    draft: CART,
    host: "philosophy.example",
    title: "Descartes and the method",
    class: "LIKELY_IRRELEVANT",
    reason: "not_allowed_no_match",
    confidence: "low",
  },
  {
    id: "M2",
    scenario: "—",
    what: "'cart' matches the whole token",
    draft: CART,
    host: "shop.example",
    title: "Shopping cart design",
    class: "RELEVANT",
    reason: "keyword",
    confidence: "high",
  },
  {
    id: "M3",
    scenario: "—",
    what: "a 2-letter keyword can match nothing at all",
    draft: SHORT,
    host: "blog.example",
    title: "He said nothing of AI",
    class: "LIKELY_IRRELEVANT",
    reason: "not_allowed_no_match",
    confidence: "low",
  },
  {
    id: "M4",
    scenario: "—",
    what: "a task ABOUT football is not nudged off a football page",
    draft: FOOTBALL,
    host: "youtube.com",
    title: "Top 10 Football Goals",
    class: "RELEVANT",
    reason: "keyword",
    confidence: "high",
  },
  {
    id: "M5",
    scenario: "—",
    what: "an allowed non-mixed host beats a distraction phrase (AC-22)",
    host: "scholar.google.com",
    title: "Top 10 Football Goals",
    class: "RELEVANT",
    reason: "allowed_host",
    confidence: "high",
  },
  {
    id: "M6",
    scenario: "—",
    what: "a vocabulary hit beats a distraction phrase (step 6 before 7)",
    host: "youtube.com",
    title: "Top 10 pattern recognition tricks",
    class: "RELEVANT",
    reason: "keyword",
    confidence: "high",
  },
  {
    id: "M7",
    scenario: "—",
    what: "an emoji-only title recognises nothing",
    host: "unknown.example",
    title: "🙂🙃👍",
    class: "LIKELY_IRRELEVANT",
    reason: "not_allowed_no_match",
    confidence: "low",
  },
  {
    id: "M8",
    scenario: "—",
    what: "a 10,000-character title still decides",
    host: "unknown.example",
    title: "x".repeat(10_000),
    class: "LIKELY_IRRELEVANT",
    reason: "not_allowed_no_match",
    confidence: "low",
  },

  // ---- D-041: the two phrase tiers, the suffix mixedUse, R1, R2, m1 and m3 ----
  {
    id: "W1",
    scenario: "—",
    what: "a weak phrase on a work host is work (M2)",
    host: "github.com",
    title: "OWASP Top 10 for 2026",
    class: "LIKELY_IRRELEVANT",
    reason: "not_allowed_no_match",
    confidence: "low",
  },
  {
    id: "W2",
    scenario: "—",
    what: "'full match' on Wikipedia is a regex article (M2)",
    host: "en.wikipedia.org",
    title: "Full match (regular expressions)",
    class: "LIKELY_IRRELEVANT",
    reason: "not_allowed_no_match",
    confidence: "low",
  },
  {
    id: "W3",
    scenario: "—",
    what: "'let's play' on GitHub is a feature request (M2)",
    host: "github.com",
    title: "Let play resume after a disconnect",
    class: "LIKELY_IRRELEVANT",
    reason: "not_allowed_no_match",
    confidence: "low",
  },
  {
    id: "W4",
    scenario: "—",
    what: "the same weak phrase on a distraction host IS a distraction (Scenario C)",
    host: "youtube.com",
    title: "Top 100 goals of the decade",
    class: "LIKELY_IRRELEVANT",
    reason: "distraction_rule",
    confidence: "high",
  },
  {
    id: "W5",
    scenario: "—",
    what: "a SUBDOMAIN as the allowlist entry inherits mixedUse (M3)",
    draft: { ...REFERENCE_DRAFT, allowedHosts: ["music.youtube.com"] },
    host: "music.youtube.com",
    title: "Lo-fi beats to relax",
    class: "UNCERTAIN",
    reason: "mixed_use_no_match",
    confidence: "high",
  },
  {
    id: "W6",
    scenario: "—",
    what: "a subdomain entry of a NON-mixed host is still RELEVANT (M3)",
    draft: { ...REFERENCE_DRAFT, allowedHosts: ["sub.classroom.google.com"] },
    host: "sub.classroom.google.com",
    title: "Anything at all",
    class: "RELEVANT",
    reason: "allowed_host",
    confidence: "high",
  },
  {
    id: "W7",
    scenario: "—",
    what: "one vocabulary token is not enough on a non-allowlisted distraction host (R1)",
    draft: {
      ...REFERENCE_DRAFT,
      objective: "Finish the chapters and watch the football documentary",
      allowedHosts: ["classroom.google.com"],
    },
    host: "youtube.com",
    title: "Top 10 Football Goals 2026",
    class: "LIKELY_IRRELEVANT",
    reason: "distraction_rule",
    confidence: "high",
  },
  {
    id: "W8",
    scenario: "—",
    what: "two distinct vocabulary tokens are enough there (R1)",
    draft: {
      ...REFERENCE_DRAFT,
      objective: "Finish the chapters and watch the football documentary",
      allowedHosts: ["classroom.google.com"],
    },
    host: "youtube.com",
    title: "Football documentary, full length",
    class: "RELEVANT",
    reason: "keyword",
    confidence: "high",
  },
  {
    id: "W9",
    scenario: "—",
    what: "a year in the objective does not make a year in a title relevant (R2)",
    draft: { ...REFERENCE_DRAFT, objective: "Finish the 2026 budget", keywords: [], taskLabel: "Budget work" },
    host: "blog.example",
    title: "Best Movies of 2026",
    class: "LIKELY_IRRELEVANT",
    reason: "not_allowed_no_match",
    confidence: "low",
  },
  {
    id: "W10",
    scenario: "—",
    what: "an entry of 'com' vouches for nothing (m1)",
    draft: { ...REFERENCE_DRAFT, allowedHosts: ["com"] },
    host: "evil.com",
    title: "Anything",
    class: "LIKELY_IRRELEVANT",
    reason: "not_allowed_no_match",
    confidence: "low",
  },
  {
    id: "W11",
    scenario: "—",
    what: "an empty titleSubstring vouches for nothing (m3)",
    host: "netflix.com",
    title: "Stranger Things",
    overrides: [{ host: "netflix.com", titleSubstring: "", createdAt: T0 }],
    class: "LIKELY_IRRELEVANT",
    reason: "distraction_rule",
    confidence: "high",
  },
];

describe("FR-C7: the labelled fixture suite", () => {
  it("has at least 40 examples and covers Scenarios A–E with at least two each", () => {
    expect(FIXTURES.length).toBeGreaterThanOrEqual(40);
    for (const scenario of ["A", "B", "C", "D", "E"]) {
      expect(FIXTURES.filter((f) => f.scenario === scenario).length).toBeGreaterThanOrEqual(2);
    }
    expect(new Set(FIXTURES.map((f) => f.id)).size).toBe(FIXTURES.length);
  });

  it("covers every reason the classifier can produce, and every class", () => {
    expect([...new Set(FIXTURES.map((f) => f.reason))].sort()).toEqual(
      [
        "allowed_host",
        "distraction_rule",
        "ephemeral",
        "excluded",
        "internal",
        "keyword",
        "mixed_use_no_match",
        "not_allowed_no_match",
        "override",
        "placeholder",
      ].sort(),
    );
    expect([...new Set(FIXTURES.map((f) => f.class))].sort()).toEqual(
      ["EXCLUDED", "LIKELY_IRRELEVANT", "RELEVANT", "UNCERTAIN"].sort(),
    );
  });

  it.each(FIXTURES.map((f) => [`${f.id} (${f.scenario}) ${f.what}`, f] as const))("%s", (_name, fixture) => {
    const active = state(fixture.draft ?? REFERENCE_DRAFT, fixture.overrides ?? []);
    const result = classifyPage(
      obs({
        host: fixture.host,
        title: fixture.title,
        noVolatile: fixture.noVolatile,
        flags: fixture.flags,
      }),
      active,
      topicOf(active),
    );
    expect(result).toEqual({ class: fixture.class, reason: fixture.reason, confidence: fixture.confidence });
  });

  it("AC-03: every Scenario A and B title is RELEVANT or UNCERTAIN, never a nudge", () => {
    for (const fixture of FIXTURES.filter((f) => f.scenario === "A" || f.scenario === "B")) {
      expect(["RELEVANT", "UNCERTAIN"]).toContain(fixture.class);
    }
  });

  it("§4: `low` confidence belongs to step 9 alone", () => {
    for (const fixture of FIXTURES) {
      expect(fixture.confidence).toBe(fixture.reason === "not_allowed_no_match" ? "low" : "high");
    }
  });
});

describe("Scenario F: on a break, nothing is classified at all", () => {
  it("the reducer never consults the classifier while ON_BREAK", () => {
    // A classifier that throws would surface as an exception if it were called, so this
    // fails if the ON_BREAK guard is removed — it does not merely assert "no change".
    const explode = () => {
      throw new Error("the classifier must not run on a break");
    };
    const active = state();
    const onBreak = reduceSession(active, cmd("break.start", { minutes: 10 }), reduceCtx(SESSION_T0 + 60_000));
    expect(onBreak.state?.session.state).toBe("ON_BREAK");
    const observed = reduceSession(
      onBreak.state,
      { kind: "observation", obs: obs({ host: "youtube.com", title: "Top 10 Football Goals" }) },
      reduceCtx(SESSION_T0 + 120_000, { classify: explode }),
    );
    expect(observed.error).toBeUndefined();
    expect(observed.state?.current).toBeUndefined();
  });
});
