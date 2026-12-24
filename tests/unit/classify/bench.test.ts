// CLASSIFIER_SPEC §9: FR-C5's classification cache is rejected for V1 because "the rules
// are pure, allocate nothing per call and run in microseconds". This keeps that premise
// CHECKED rather than assumed — if the rules ever become slow enough to want a cache,
// this fails and the decision is revisited rather than silently wrong.
//
// Thresholds are an order of magnitude above what the rules cost, so the test catches a
// regression in kind (a quadratic scan, a per-call rebuild) and not the noise of a loaded
// machine. They also have to hold under `vitest --coverage`, whose v8 instrumentation
// costs about 3x: the figures below are printed on every run so the day's log can quote
// the real ones rather than the ceiling. The long-title case additionally asserts a
// RATIO against a short title measured in the same process, which no instrumentation or
// machine speed can move — that is the part that would catch a super-linear tokeniser.
import { describe, expect, it } from "vitest";
import { buildTopicContext, classifyPage } from "../../../src/core/classify";
import { obs, REFERENCE_DRAFT, state, topicOf } from "./helpers";

const WORST_CASE_DRAFT = {
  ...REFERENCE_DRAFT,
  // The validators' own limits: 40 keywords, 50 allowed hosts, a 120-char label.
  taskLabel: "Study pattern recognition and statistical learning across chapters one to four".slice(0, 120),
  objective: "Finish chapters one to four and write a summary of each one, with references".slice(0, 300),
  nextStep: "Re-read the clustering section and the worked examples".slice(0, 500),
  keywords: Array.from({ length: 40 }, (_, i) => `keyword phrase number ${i} recognition`),
  allowedHosts: [...REFERENCE_DRAFT.allowedHosts, ...Array.from({ length: 46 }, (_, i) => `host${i}.example.com`)],
};

const measure = (runs: number, fn: () => void): number => {
  for (let i = 0; i < 200; i++) fn(); // warm-up
  const started = performance.now();
  for (let i = 0; i < runs; i++) fn();
  return (performance.now() - started) / runs;
};

describe("the rules are fast, so no cache (§9)", () => {
  const st = state(WORST_CASE_DRAFT);
  const topic = topicOf(st);

  it("a realistic title classifies in well under 1 ms", () => {
    const page = obs({ host: "youtube.com", title: "Top 10 Football Goals of the 2026 season, part two" });
    const perCall = measure(5_000, () => classifyPage(page, st, topic));
    console.log(`classify, 120-char title, 40 keywords, 50 hosts: ${(perCall * 1000).toFixed(1)} µs per call`);
    expect(perCall).toBeLessThan(0.1);
  });

  it("the step-9 path — the one that runs every rule before deciding — is just as fast", () => {
    const page = obs({ host: "unknown.example", title: "Nothing here is recognised by any rule at all" });
    const perCall = measure(5_000, () => classifyPage(page, st, topic));
    console.log(`classify, full rule set to step 9: ${(perCall * 1000).toFixed(1)} µs per call`);
    expect(perCall).toBeLessThan(0.1);
  });

  it("a 10,000-character title stays bounded (the tokeniser's work cap)", () => {
    const short = obs({ host: "unknown.example", title: "lorem ipsum dolor sit amet" });
    const long = obs({ host: "unknown.example", title: "lorem ipsum dolor sit amet ".repeat(400) });
    const shortCall = measure(2_000, () => classifyPage(short, st, topic));
    const longCall = measure(200, () => classifyPage(long, st, topic));
    console.log(
      `classify, 10,800-char title: ${(longCall * 1000).toFixed(1)} µs per call ` +
        `(${(longCall / shortCall).toFixed(0)}x a 26-char title)`,
    );
    // Before the tokeniser's 2,000-character work cap this measured 1.2 ms uninstrumented,
    // i.e. NOT the "well under 1 ms" that §9 rejected FR-C5's cache on.
    expect(longCall).toBeLessThan(4);
    expect(longCall / shortCall).toBeLessThan(150);
  });

  it("building the TopicContext is cheap enough to do once per service-worker wake", () => {
    const perCall = measure(1_000, () => buildTopicContext(st.session));
    console.log(`buildTopicContext, 40 keywords, 50 hosts: ${(perCall * 1000).toFixed(1)} µs per call`);
    expect(perCall).toBeLessThan(1);
  });
});
