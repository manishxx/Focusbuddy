// CLASSIFIER_SPEC §9: FR-C5's classification cache is rejected for V1 because "the rules
// are pure, allocate nothing per call and run in microseconds". This keeps that premise
// CHECKED rather than assumed — if the rules ever become slow enough to want a cache,
// this fails and the decision is revisited rather than silently wrong.
//
// D-053: the thresholds used to be absolute milliseconds, with a comment claiming they
// were an order of magnitude above cost and so immune to "the noise of a loaded machine".
// That claim was false. On this machine at load average ~5 the same assertions fail on the
// Day 12 tree with no Day 13 code present, and pass when the file runs alone — a test that
// reports a cache decision needs revisiting because other tests were running alongside it
// is a false alarm, and a false alarm in a blocking suite is worse than no alarm.
//
// Every budget here is therefore RELATIVE to a calibration workload measured in the same
// process: splitting and lowercasing a title-length string, which is the kind of primitive
// work the tokeniser does. Measured on 2026-12-29, the calibration itself ranged from 0.78 µs
// (bench alone, no coverage) to 3.36 µs (full suite under coverage) — a factor of 4.3 — while
// the ratios below stayed in band. Machine speed and load scale both sides; a quadratic scan
// or a per-call rebuild does not.
//
// The calibration cancels machine speed but NOT v8's coverage instrumentation, because the
// calibration is test-file code and the rules are instrumented `src/**` code. The first
// attempt at this file derived its ceilings from uninstrumented runs and set them 4–5x too
// tight, which failed CI on an idle machine — the same mistake as the absolute thresholds,
// one level up. **Every ceiling below is therefore derived from runs under `--coverage`,
// which is how CI runs it**, with about 3x headroom over the worst observed value:
//
//   classify, realistic title   28–39x   ceiling 150x
//   classify, full rule set     16–23x   ceiling 150x
//   buildTopicContext          402–592x  ceiling 2 000x
//   classify, 10 800-char title 1 040–1 450x (one 2 041x reported) ceiling 6 000x
//
// Absolute microseconds are still printed on every run, so a day's log can quote what the
// rules really cost. The long-title case also asserts a RATIO against a short title measured
// in the same process (49–52x against a 150x ceiling); that is the assertion that would catch
// a super-linear tokeniser, and it is unaffected by instrumentation.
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

/**
 * The calibration workload: the primitive string work one tokenise does, with no project
 * code in it. Its own cost tracks the machine's current speed, so dividing by it turns a
 * wall-clock measurement into a machine-independent one.
 */
const CALIBRATION_TITLE = "Top 10 Football Goals of the 2026 season, part two and some more words here";
const calibrationWork = (): void => {
  let n = 0;
  for (const word of CALIBRATION_TITLE.toLowerCase().split(/\s+/)) n += word.length;
  if (n <= 0) throw new Error("calibration did no work");
};

describe("the rules are fast, so no cache (§9)", () => {
  const st = state(WORST_CASE_DRAFT);
  const topic = topicOf(st);
  const calibration = measure(20_000, calibrationWork);
  const budget = (ratio: number): number => ratio * calibration;

  it("a realistic title classifies in well under 1 ms", () => {
    const page = obs({ host: "youtube.com", title: "Top 10 Football Goals of the 2026 season, part two" });
    const perCall = measure(5_000, () => classifyPage(page, st, topic));
    console.log(
      `classify, 120-char title, 40 keywords, 50 hosts: ${(perCall * 1000).toFixed(1)} µs per call ` +
        `(${(perCall / calibration).toFixed(1)}x calibration)`,
    );
    expect(perCall).toBeLessThan(budget(150));
  });

  it("the step-9 path — the one that runs every rule before deciding — is just as fast", () => {
    const page = obs({ host: "unknown.example", title: "Nothing here is recognised by any rule at all" });
    const perCall = measure(5_000, () => classifyPage(page, st, topic));
    console.log(
      `classify, full rule set to step 9: ${(perCall * 1000).toFixed(1)} µs per call ` +
        `(${(perCall / calibration).toFixed(1)}x calibration)`,
    );
    expect(perCall).toBeLessThan(budget(150));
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
    expect(longCall).toBeLessThan(budget(6_000));
    expect(longCall / shortCall).toBeLessThan(150);
  });

  it("building the TopicContext is cheap enough to do once per service-worker wake", () => {
    const perCall = measure(1_000, () => buildTopicContext(st.session));
    console.log(
      `buildTopicContext, 40 keywords, 50 hosts: ${(perCall * 1000).toFixed(1)} µs per call ` +
        `(${(perCall / calibration).toFixed(0)}x calibration)`,
    );
    expect(perCall).toBeLessThan(budget(2_000));
  });
});
