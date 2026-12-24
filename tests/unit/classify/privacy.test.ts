// CLASSIFIER_SPEC §10 / D-028 / DATA_MODEL invariant 1: nothing the classifier returns
// varies with the title except the enum `class` and the enum `reason`.
//
// This is the test that fails the moment someone returns a matched term, a title length,
// a hash, a prefix or a debug string: the returned object is compared key by key against
// the closed enum sets, for titles chosen to be maximally distinguishable.
import { describe, expect, it } from "vitest";
import { classifyPage } from "../../../src/core/classify";
import { REASON_CODES, RELEVANCE_CLASSES } from "../../../src/core/storage/validate";
import { obs, state, topicOf } from "./helpers";

const st = state();
const topic = topicOf(st);

const TITLES = [
  "Pattern Recognition — Chapter 1",
  "Top 10 Football Goals",
  "K Nearest Neighbors Explained",
  "my-secret-project-codename-abcdef",
  "Dr Patel, appointment on Tuesday",
  "a".repeat(5_000),
  "🙂 emoji only 🙂",
  "",
];
const HOSTS = ["classroom.google.com", "youtube.com", "news.example", "en.wikipedia.org"];

describe("D-028: only a class and a reason may depend on the title", () => {
  it("the returned object has exactly three keys, all of them closed enums", () => {
    for (const host of HOSTS) {
      for (const title of TITLES) {
        const result = classifyPage(obs({ host, title }), st, topic);
        expect(Object.keys(result).sort()).toEqual(["class", "confidence", "reason"]);
        expect(RELEVANCE_CLASSES).toContain(result.class);
        expect(REASON_CODES).toContain(result.reason);
        expect(["high", "low"]).toContain(result.confidence);
        // Nothing stringifiable in the result contains any part of the title.
        const dump = JSON.stringify(result);
        for (const word of title.split(/\s+/).filter((w) => w.length >= 3)) {
          expect(dump.toLowerCase()).not.toContain(word.toLowerCase());
        }
      }
    }
  });

  it("two different titles that reach the same step return byte-identical results", () => {
    const a = classifyPage(obs({ host: "news.example", title: "my-secret-project-codename" }), st, topic);
    const b = classifyPage(obs({ host: "news.example", title: "Dr Patel, appointment on Tuesday" }), st, topic);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("`confidence` is a function of the reason alone, never of the title", () => {
    const byReason = new Map<string, Set<string>>();
    for (const host of [...HOSTS, undefined]) {
      for (const title of TITLES) {
        const result = classifyPage(obs({ host, title }), st, topic);
        const seen = byReason.get(result.reason) ?? new Set<string>();
        seen.add(result.confidence);
        byReason.set(result.reason, seen);
      }
    }
    expect(byReason.size).toBeGreaterThan(2);
    for (const [, confidences] of byReason) expect(confidences.size).toBe(1);
  });

  it("the classifier does not mutate the observation, the state or the topic context", () => {
    const observation = obs({ host: "youtube.com", title: "Top 10 Football Goals" });
    const before = JSON.stringify({ observation, state: st, topic: { ...topic, vocabulary: [...topic.vocabulary] } });
    classifyPage(observation, st, topic);
    const after = JSON.stringify({ observation, state: st, topic: { ...topic, vocabulary: [...topic.vocabulary] } });
    expect(after).toBe(before);
  });
});
