// CLASSIFIER_SPEC §2: the shell builds the TopicContext and closes over it, so the
// reducer's `classify` port keeps its two-argument shape.
import { describe, expect, it, vi } from "vitest";

const buildCalls = { count: 0 };
vi.mock("../../../src/core/classify", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/core/classify")>();
  return {
    ...actual,
    buildTopicContext: (...args: Parameters<typeof actual.buildTopicContext>) => {
      buildCalls.count++;
      return actual.buildTopicContext(...args);
    },
  };
});

const { createClassifier } = await import("../../../src/shell/engine/classifier");
const { state, obs, REFERENCE_DRAFT } = await import("../classify/helpers");

describe("createClassifier", () => {
  it("classifies through the real rules", () => {
    const classify = createClassifier();
    const st = state();
    expect(classify(obs({ host: "classroom.google.com", title: "Chapter 1" }), st)).toEqual({
      class: "RELEVANT",
      reason: "allowed_host",
      confidence: "high",
    });
    expect(classify(obs({ host: "youtube.com", title: "Top 10 Football Goals" }), st).class).toBe("LIKELY_IRRELEVANT");
  });

  it("builds the topic context ONCE for a run of observations in one session", () => {
    const classify = createClassifier();
    const st = state();
    buildCalls.count = 0;
    for (let i = 0; i < 25; i++) classify(obs({ host: "news.example", title: `page ${i}` }), st);
    expect(buildCalls.count).toBe(1);
  });

  it("rebuilds it when the config it is a function of changes, so it is never stale", () => {
    // `session.updateNote` edits the objective and the next step, both of which feed the
    // vocabulary (FR-C4). A memo keyed only on the session id would answer with the old
    // vocabulary for the rest of the service-worker's life.
    const classify = createClassifier();
    const before = state();
    expect(classify(obs({ host: "news.example", title: "Thermodynamics" }), before).reason).toBe(
      "not_allowed_no_match",
    );
    const after = { ...before, session: { ...before.session, nextStep: "Revise thermodynamics chapter" } };
    buildCalls.count = 0;
    expect(classify(obs({ host: "news.example", title: "Thermodynamics" }), after).reason).toBe("keyword");
    expect(buildCalls.count).toBe(1);
  });

  it("rebuilds it for a different session, and for changed keywords or allowed hosts", () => {
    const classify = createClassifier();
    const first = state();
    classify(obs({ host: "news.example", title: "x" }), first);
    buildCalls.count = 0;
    const other = state({ ...REFERENCE_DRAFT, keywords: ["thermodynamics"] });
    expect(classify(obs({ host: "news.example", title: "Thermodynamics" }), other).reason).toBe("keyword");
    const hosts = state({ ...REFERENCE_DRAFT, allowedHosts: ["news.example"] });
    expect(classify(obs({ host: "news.example", title: "Anything" }), hosts).reason).toBe("allowed_host");
    expect(buildCalls.count).toBe(2);
  });

  it("is total, and reports a diag code when the classification fails (D-041 m4, m5)", () => {
    const codes: string[] = [];
    const classify = createClassifier({ onError: (code) => codes.push(code) });
    const st = state();
    // A session whose keywords cannot be stringified: `topicKey` throws before the core
    // classifier is ever reached, which is the gap m4 names.
    const circular: unknown[] = [];
    circular.push(circular);
    const broken = { ...st, session: { ...st.session, keywords: circular } };
    expect(() => classify(obs({ host: "a.example", title: "x" }), broken as never)).not.toThrow();
    expect(classify(obs({ host: "a.example", title: "x" }), broken as never)).toEqual({
      class: "UNCERTAIN",
      reason: "placeholder",
      confidence: "high",
    });
    expect(codes).toEqual(["E_CLASSIFY_FAILED", "E_CLASSIFY_FAILED"]);
    // A throwing diag hook must not fail an input either.
    const noisy = createClassifier({
      onError: () => {
        throw new Error("diag is best effort");
      },
    });
    expect(() => noisy(obs({ host: "a.example", title: "x" }), broken as never)).not.toThrow();
    // And a healthy classification reports nothing.
    codes.length = 0;
    expect(classify(obs({ host: "classroom.google.com", title: "Chapter 1" }), st).reason).toBe("allowed_host");
    expect(codes).toEqual([]);
  });

  it("each engine evaluation gets its own memo (nothing is shared or persisted)", () => {
    const a = createClassifier();
    const b = createClassifier();
    const st = state();
    buildCalls.count = 0;
    a(obs({ host: "news.example", title: "x" }), st);
    b(obs({ host: "news.example", title: "x" }), st);
    expect(buildCalls.count).toBe(2);
  });
});
