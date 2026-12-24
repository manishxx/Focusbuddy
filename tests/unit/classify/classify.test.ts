// CLASSIFIER_SPEC §3: the ten steps, in order, with the pairwise order asserted.
//
// Every "step N beats step N+1" test uses an input where BOTH steps match, so the test
// fails if the two steps are swapped — a test that passes whichever way round the code
// runs is worse than no test (Day 09 and Day 10 each shipped some).
import { describe, expect, it } from "vitest";
import { CLASSIFY_FAILED_DIAG, classifyPage, matchAllowedHost } from "../../../src/core/classify";
import { REASON_CODES, validateActiveState } from "../../../src/core/storage/validate";
import type { ActiveState, Override } from "../../../src/core/types";
import { obs, REFERENCE_DRAFT, state, topicOf, T0 } from "./helpers";

const st = state();
const topic = topicOf(st);
const run = (options: Parameters<typeof obs>[0], active: ActiveState = st) =>
  classifyPage(obs(options), active, topicOf(active));

const override = (host: string, titleSubstring?: string): Override => ({
  host,
  createdAt: T0,
  ...(titleSubstring !== undefined && { titleSubstring }),
});

describe("the steps", () => {
  it("1 excluded", () => {
    expect(run({ flags: { excluded: true }, noVolatile: true })).toEqual({
      class: "EXCLUDED",
      reason: "excluded",
      confidence: "high",
    });
  });

  it("2 internal", () => {
    expect(run({ flags: { internal: true }, noVolatile: true })).toEqual({
      class: "EXCLUDED",
      reason: "internal",
      confidence: "high",
    });
  });

  it("2a ephemeral (a private window is time accounting only)", () => {
    expect(run({ flags: { ephemeral: true }, noVolatile: true })).toEqual({
      class: "UNCERTAIN",
      reason: "ephemeral",
      confidence: "high",
    });
  });

  it("3 placeholder, an empty title, no volatile at all, and no host", () => {
    const expected = { class: "UNCERTAIN", reason: "placeholder", confidence: "high" };
    expect(run({ host: "youtube.com", title: "YouTube", flags: { placeholder: true } })).toEqual(expected);
    expect(run({ host: "youtube.com", title: "   " })).toEqual(expected);
    expect(run({ host: "youtube.com", noVolatile: true })).toEqual(expected);
    expect(run({ title: "Pattern Recognition" })).toEqual(expected);
  });

  it("4 an override: host equality plus a plain case-insensitive substring", () => {
    const withOverride = state(REFERENCE_DRAFT, [override("netflix.com", "Course")]);
    expect(run({ host: "netflix.com", title: "COURSE: thermodynamics" }, withOverride)).toEqual({
      class: "RELEVANT",
      reason: "override",
      confidence: "high",
    });
    // The substring must actually occur; otherwise the later steps decide.
    expect(run({ host: "netflix.com", title: "Stranger Things" }, withOverride).reason).toBe("distraction_rule");
    // Host equality, not the subdomain rule: an override is a page the user vouched for.
    expect(run({ host: "www.netflix.com", title: "Course one" }, withOverride).reason).toBe("override");
    expect(run({ host: "dvd.netflix.com", title: "Course one" }, withOverride).reason).not.toBe("override");
    // No titleSubstring: the whole host is vouched for.
    const hostOnly = state(REFERENCE_DRAFT, [override("news.ycombinator.com")]);
    expect(run({ host: "news.ycombinator.com", title: "Anything at all" }, hostOnly).reason).toBe("override");
    // D-041 m3: an empty substring does not vouch for the whole host. Step 4 is the one
    // step that eats a user-authored string, so it checks rather than trusting the
    // validator that blocks it today.
    const empty = state(REFERENCE_DRAFT, [{ host: "netflix.com", titleSubstring: "", createdAt: T0 }]);
    expect(run({ host: "netflix.com", title: "Stranger Things" }, empty).reason).not.toBe("override");
    // No regex: a substring with regex metacharacters is matched literally.
    const re = state(REFERENCE_DRAFT, [override("example.org", "a.c")]);
    expect(run({ host: "example.org", title: "abc" }, re).reason).not.toBe("override");
    expect(run({ host: "example.org", title: "xa.cx" }, re).reason).toBe("override");
  });

  it("5 an allowed, non-mixed-use host is RELEVANT whatever its title says (AC-22)", () => {
    expect(run({ host: "classroom.google.com", title: "Top 10 Football Goals" })).toEqual({
      class: "RELEVANT",
      reason: "allowed_host",
      confidence: "high",
    });
  });

  it("5 an allowed host matches its subdomains, longest entry first", () => {
    expect(run({ host: "sub.classroom.google.com", title: "Anything" }).reason).toBe("allowed_host");
    expect(matchAllowedHost("en.wikipedia.org", ["wikipedia.org"])).toBe("wikipedia.org");
    expect(matchAllowedHost("music.youtube.com", ["youtube.com", "music.youtube.com"])).toBe("music.youtube.com");
    expect(matchAllowedHost("notyoutube.com", ["youtube.com"])).toBeUndefined();
    expect(matchAllowedHost("a.example", [""])).toBeUndefined();
    // D-041 m1: an entry needs at least two labels, so `com` cannot vouch for every .com.
    expect(matchAllowedHost("evil.com", ["com"])).toBeUndefined();
    expect(matchAllowedHost("localhost", ["localhost"])).toBeUndefined();
    expect(matchAllowedHost("a.localhost", ["a.localhost"])).toBe("a.localhost");
  });

  it("6 a vocabulary hit on any host, including one nobody allowed", () => {
    expect(run({ host: "docs.example.com", title: "Pattern Recognition notes" })).toEqual({
      class: "RELEVANT",
      reason: "keyword",
      confidence: "high",
    });
  });

  it("6 a phrase hit is enough on its own (a vocabulary with nothing in it)", () => {
    // Built by hand: under the spec's own §2 rule every keyword token is ALSO in the
    // vocabulary, so this is the only way to see the phrase arm decide on its own.
    const phraseOnly = { vocabulary: new Set<string>(), phrases: [["pattern", "recognition"]], mixedUse: {} };
    expect(classifyPage(obs({ host: "a.example", title: "On pattern recognition" }), st, phraseOnly).reason).toBe(
      "keyword",
    );
    expect(classifyPage(obs({ host: "a.example", title: "Recognition of a pattern" }), st, phraseOnly).reason).toBe(
      "not_allowed_no_match",
    );
  });

  it("6 on a NON-allowlisted distraction host, one vocabulary token is not enough (D-041 R1)", () => {
    // The review's demonstration: an objective merely mentioning football made
    // "Top 10 Football Goals 2026" a confident RELEVANT — the silent failure of
    // principle 1. Two distinct tokens, or a phrase, are needed there.
    const football = state({
      ...REFERENCE_DRAFT,
      objective: "Finish the chapters and watch the football documentary",
      allowedHosts: ["classroom.google.com"],
    });
    expect(run({ host: "youtube.com", title: "Top 10 Football Goals 2026" }, football)).toEqual({
      class: "LIKELY_IRRELEVANT",
      reason: "distraction_rule",
      confidence: "high",
    });
    // Two distinct vocabulary tokens DO pass on the same host.
    expect(run({ host: "youtube.com", title: "Football documentary, full length" }, football).reason).toBe("keyword");
    // The same single token is enough on a host that is not a distraction host...
    expect(run({ host: "blog.example", title: "Top 10 Football Goals 2026" }, football).reason).toBe("keyword");
    // ...and on an ALLOWLISTED distraction host, so "research YouTube's algorithm" works.
    const allowed = state({ ...REFERENCE_DRAFT, keywords: ["recommendation algorithm"] });
    expect(run({ host: "youtube.com", title: "How the algorithm ranks videos" }, allowed).reason).toBe("keyword");
    // One token repeated is still one DISTINCT token.
    expect(run({ host: "youtube.com", title: "Football football football" }, football).reason).not.toBe("keyword");
  });

  it("7 a distraction phrase, and a distraction host the user did not allow", () => {
    expect(run({ host: "youtube.com", title: "Top 10 Football Goals" })).toEqual({
      class: "LIKELY_IRRELEVANT",
      reason: "distraction_rule",
      confidence: "high",
    });
    expect(run({ host: "netflix.com", title: "Stranger Things" }).reason).toBe("distraction_rule");
    expect(run({ host: "m.tiktok.com", title: "Anything" }).reason).toBe("distraction_rule");
  });

  it("7 the WEAK phrase tier needs a distraction host; the strong tier does not (D-041 M2)", () => {
    // `top N` is the commonest listicle form AND the commonest legitimate one in
    // technical reading, so the host is what separates them.
    expect(run({ host: "youtube.com", title: "Top 10 Football Goals" }).reason).toBe("distraction_rule");
    expect(run({ host: "github.com", title: "OWASP Top 10 for 2026" })).toEqual({
      class: "LIKELY_IRRELEVANT",
      reason: "not_allowed_no_match",
      confidence: "low",
    });
    expect(run({ host: "en.wikipedia.org", title: "Full match (regular expressions)" }).reason).toBe(
      "not_allowed_no_match",
    );
    // A strong phrase still decides anywhere.
    expect(run({ host: "blog.example", title: "Funny moments compilation" }).reason).toBe("distraction_rule");
  });

  it("7 a distraction host the user DID allow is not a distraction (AC-03, PRD Scenario B)", () => {
    // youtube.com is on the allowlist and mixed-use, so step 5 does not answer and the
    // host arm must not either: the PRD's known limit is UNCERTAIN, never a nudge.
    expect(run({ host: "youtube.com", title: "K Nearest Neighbors Explained" })).toEqual({
      class: "UNCERTAIN",
      reason: "mixed_use_no_match",
      confidence: "high",
    });
  });

  it("8 an allowed mixed-use host with nothing matched is UNCERTAIN (FR-C3)", () => {
    expect(run({ host: "music.youtube.com", title: "Lo-fi beats to relax" })).toEqual({
      class: "UNCERTAIN",
      reason: "mixed_use_no_match",
      confidence: "high",
    });
  });

  it("9 a non-allowed host with no match is the one low-confidence verdict (§4)", () => {
    expect(run({ host: "news.ycombinator.com", title: "Hacker News" })).toEqual({
      class: "LIKELY_IRRELEVANT",
      reason: "not_allowed_no_match",
      confidence: "low",
    });
  });

  it("10 (AI) is not in V1: the classifier takes no hook and never returns reason `ai`", () => {
    // Its inputs are an observation, a state and a topic context — there is no provider,
    // no callback and no async anywhere for an AI step to be wired into by accident (§9).
    expect(Object.keys(topic).sort()).toEqual(["mixedUse", "phrases", "vocabulary"]);
    expect(classifyPage(obs({ host: "a.example", title: "x" }), st, topic)).not.toBeInstanceOf(Promise);
  });
});

describe("the step order, pair by pair (FR-C2)", () => {
  it("1 beats 2: excluded and internal together are `excluded`", () => {
    expect(run({ flags: { excluded: true, internal: true }, noVolatile: true }).reason).toBe("excluded");
  });

  it("2 beats 2a: internal and ephemeral together are `internal`", () => {
    expect(run({ flags: { internal: true, ephemeral: true }, noVolatile: true }).reason).toBe("internal");
  });

  it("2a beats 3: ephemeral and placeholder together are `ephemeral`", () => {
    expect(run({ flags: { ephemeral: true, placeholder: true }, noVolatile: true }).reason).toBe("ephemeral");
  });

  it("1 and 2 beat 4: exclusion wins over an override, and the UI says so", () => {
    const vouched = state(REFERENCE_DRAFT, [override("bank.example", "Statement")]);
    expect(run({ host: "bank.example", title: "Statement", flags: { excluded: true } }, vouched).reason).toBe(
      "excluded",
    );
    expect(run({ host: "bank.example", title: "Statement", flags: { internal: true } }, vouched).reason).toBe(
      "internal",
    );
  });

  it("3 beats 4: a placeholder title with a matching override is still `placeholder`", () => {
    const vouched = state(REFERENCE_DRAFT, [override("d.example", "d.example")]);
    expect(run({ host: "d.example", title: "d.example", flags: { placeholder: true } }, vouched).reason).toBe(
      "placeholder",
    );
    // Proof the override WOULD have matched without the placeholder flag.
    expect(run({ host: "d.example", title: "d.example" }, vouched).reason).toBe("override");
  });

  it("4 beats 5: an override on an allowed host reports `override`, not `allowed_host`", () => {
    const vouched = state(REFERENCE_DRAFT, [override("classroom.google.com", "Chapter")]);
    expect(run({ host: "classroom.google.com", title: "Chapter 1" }, vouched).reason).toBe("override");
    expect(run({ host: "classroom.google.com", title: "Chapter 1" }).reason).toBe("allowed_host");
  });

  it("5 beats 6: an allowed non-mixed host with a vocabulary hit reports `allowed_host`", () => {
    expect(run({ host: "classroom.google.com", title: "Pattern Recognition" }).reason).toBe("allowed_host");
    expect(run({ host: "docs.example.com", title: "Pattern Recognition" }).reason).toBe("keyword");
  });

  it("6 beats 7: a vocabulary hit beats a distraction phrase, so a task ABOUT football stands", () => {
    // Both match: "pattern" is in the vocabulary and "top 10" is a distraction phrase.
    expect(run({ host: "youtube.com", title: "Top 10 pattern recognition tricks" })).toEqual({
      class: "RELEVANT",
      reason: "keyword",
      confidence: "high",
    });
    // The spec's own example, with a football session: the same title, the other verdict.
    const football = state({ ...REFERENCE_DRAFT, taskLabel: "Study football tactics", keywords: ["football"] });
    expect(run({ host: "youtube.com", title: "Top 10 Football Goals" }, football).reason).toBe("keyword");
    expect(run({ host: "youtube.com", title: "Top 10 Football Goals" }).reason).toBe("distraction_rule");
  });

  it("7 beats 8: a distraction phrase on an allowed mixed-use host is a distraction", () => {
    expect(run({ host: "youtube.com", title: "Funny moments compilation" }).reason).toBe("distraction_rule");
    expect(run({ host: "youtube.com", title: "Kernel methods, part two" }).reason).toBe("mixed_use_no_match");
  });

  it("7 beats 9: a non-allowed distraction host gets the specific reason, not the generic one", () => {
    expect(run({ host: "tiktok.com", title: "Someone cooking" }).reason).toBe("distraction_rule");
    expect(run({ host: "cooking.example", title: "Someone cooking" }).reason).toBe("not_allowed_no_match");
  });

  it("8 and 9 are mutually exclusive, and only 9 is low confidence", () => {
    // A host is either on the allowlist (8, when mixed-use) or not (9); no input reaches
    // both, so the pair is asserted as its two branches.
    expect(run({ host: "youtube.com", title: "Kernel methods" })).toEqual({
      class: "UNCERTAIN",
      reason: "mixed_use_no_match",
      confidence: "high",
    });
    expect(run({ host: "unknown.example", title: "Kernel methods" }).reason).toBe("not_allowed_no_match");
  });
});

describe("totality and the `unclassified` guard (§8)", () => {
  const titles = [
    "",
    "   ",
    "🙂🙃👍",
    "a".repeat(10_000),
    "\uD800",
    "\uDFFF\uD800 lone surrogates \uD83D",
    "Top 10 Football Goals",
    "Pattern Recognition",
    "ПАТТЕРН распознавание",
    "تعرف على الأنماط",
    "<script>alert(1)</script>",
    "../../etc/passwd",
    "%%%%%%",
  ];
  const hosts = [
    undefined,
    "",
    "youtube.com",
    "classroom.google.com",
    "news.example",
    "192.168.0.1",
    "xn--80ak6aa92e.com",
  ];

  const everyFlagCombination = () => {
    const out: { excluded: boolean; internal: boolean; placeholder: boolean; ephemeral: boolean }[] = [];
    for (const excluded of [false, true])
      for (const internal of [false, true])
        for (const placeholder of [false, true])
          for (const ephemeral of [false, true]) out.push({ excluded, internal, placeholder, ephemeral });
    return out;
  };

  it("never throws and always returns a valid triple, over the whole flag space", () => {
    const seen = new Set<string>();
    let calls = 0;
    for (const flags of everyFlagCombination()) {
      for (const host of hosts) {
        for (const title of titles) {
          for (const noVolatile of [false, true]) {
            const result = classifyPage(obs({ flags, host, title, noVolatile }), st, topic);
            calls++;
            expect(["RELEVANT", "UNCERTAIN", "LIKELY_IRRELEVANT", "EXCLUDED"]).toContain(result.class);
            expect(REASON_CODES).toContain(result.reason);
            expect(["high", "low"]).toContain(result.confidence);
            seen.add(result.reason);
          }
        }
      }
    }
    expect(calls).toBeGreaterThan(1_000);
    // The guard: no path returns the Day 09 legacy reason.
    expect(seen.has("unclassified")).toBe(false);
    expect(seen.has("ai")).toBe(false);
  });

  it("the validators still ACCEPT `unclassified` for a record a Day 09/10 build wrote", () => {
    // Removing it from the accepted set would make a running session's state invalid, and
    // the engine ends an invalid session.active as corrupt: D-036's M4 all over again.
    expect(REASON_CODES).toContain("unclassified");
    const legacy = {
      ...st,
      current: {
        segmentSeq: 0,
        tabId: 7,
        host: "docs.example.com",
        class: "UNCERTAIN",
        reason: "unclassified",
        since: T0,
      },
    };
    const parsed = validateActiveState(legacy);
    expect(parsed.ok).toBe(true);
  });

  it("a state with an override still validates (step 4's input is a storable shape)", () => {
    const vouched = state(REFERENCE_DRAFT, [override("example.org", "Chapter")]);
    expect(validateActiveState(vouched).ok).toBe(true);
  });

  it("the last-resort guard returns the verdict that neither interrupts nor credits", () => {
    const hostile = {
      tabId: 1,
      at: T0,
      flags: { excluded: false, internal: false, placeholder: false, ephemeral: false },
      host: "a.example",
      get volatile(): { title: string } {
        throw new Error("hostile observation");
      },
    };
    expect(classifyPage(hostile as never, st, topic)).toEqual({
      class: "UNCERTAIN",
      reason: "placeholder",
      confidence: "high",
    });
  });

  it("the last-resort guard reports a diag code, not a new reason (D-041 m5)", () => {
    // A classifier bug in the field must not read as "the page had not loaded yet".
    const hostile = {
      tabId: 1,
      at: T0,
      flags: { excluded: false, internal: false, placeholder: false, ephemeral: false },
      host: "a.example",
      get volatile(): { title: string } {
        throw new Error("hostile observation");
      },
    };
    const codes: string[] = [];
    const result = classifyPage(hostile, st, topic, (code) => codes.push(code));
    expect(codes).toEqual([CLASSIFY_FAILED_DIAG]);
    expect(CLASSIFY_FAILED_DIAG).toMatch(/^[A-Z][A-Z0-9_]{2,40}$/); // DATA_MODEL §8 diag rule
    expect(result).toEqual({ class: "UNCERTAIN", reason: "placeholder", confidence: "high" });
    // A healthy classification reports nothing.
    const quiet: string[] = [];
    classifyPage(obs({ host: "a.example", title: "Pattern" }), st, topic, (code) => quiet.push(code));
    expect(quiet).toEqual([]);
    // A throwing hook must not make the classifier throw.
    expect(() =>
      classifyPage(hostile, st, topic, () => {
        throw new Error("diag is best effort");
      }),
    ).not.toThrow();
  });

  it("survives a malformed state and a malformed topic", () => {
    expect(() => classifyPage(obs({ host: "a.example", title: "x" }), {} as never, topic)).not.toThrow();
    expect(() => classifyPage(obs({ host: "a.example", title: "x" }), st)).not.toThrow();
    expect(classifyPage(obs({ host: "a.example", title: "Pattern" }), st).reason).toBe("not_allowed_no_match");
  });
});
