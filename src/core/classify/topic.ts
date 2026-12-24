/**
 * The topic context (CLASSIFIER_SPEC §2, FR-C4): a **pure function of `SessionConfig`**.
 *
 * Nothing here is persisted (principle 5): the shell derives it at every service-worker
 * wake, so there is no schema change and no migration — the Day 10 lesson (D-036 M4)
 * applied before it bites.
 */
import { mixedUseFor } from "../parser";
import type { SessionConfig } from "../types";
import { selectPacks, type TopicPack } from "./packs";
import { tokenise } from "./tokens";

export type TopicContext = {
  /** Stemmed tokens from taskLabel, objective, nextStep and keywords, plus matched packs. */
  vocabulary: ReadonlySet<string>;
  /** Multi-word keyword phrases, stemmed token arrays, matched as consecutive runs. */
  phrases: readonly (readonly string[])[];
  /** Per allowed host, from the parser dictionary (`mixedUseFor`). */
  mixedUse: Readonly<Record<string, boolean>>;
};

/**
 * Digits in the **vocabulary** need 3 of them. The tokeniser keeps "10" so that the
 * distraction phrase "top 10" can exist, but an objective of "finish chapters 1-4" or
 * "read 20 pages" must not put a bare number into the vocabulary: every title with that
 * number would then be a confident RELEVANT, which is the one failure direction that
 * silently defeats the product (principle 1).
 *
 * A **year** (1900–2099) is excluded as well (D-041 R2): years are the commonest 4-digit
 * token in both a task description and an entertainment title, so "finish the 2026
 * budget" must not make "Best Movies of 2026" relevant.
 */
const VOCAB_MIN_DIGITS = 3;
const YEAR_MIN = 1900;
const YEAR_MAX = 2099;
const DIGITS = /^[0-9]+$/;

function vocabularyAllows(token: string): boolean {
  if (!DIGITS.test(token)) return true;
  if (token.length < VOCAB_MIN_DIGITS) return false;
  if (token.length !== 4) return true;
  const value = Number(token);
  return value < YEAR_MIN || value > YEAR_MAX;
}

const asStrings = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

const asString = (value: unknown): string => (typeof value === "string" ? value : "");

/**
 * Builds the context. Total: a malformed config (wrong types, missing fields) yields an
 * empty vocabulary rather than a throw, because the classifier must never throw (§1.4)
 * and this runs on the same path.
 */
export function buildTopicContext(config: SessionConfig, packs?: readonly TopicPack[]): TopicContext {
  const fields = [asString(config?.taskLabel), asString(config?.objective), asString(config?.nextStep)];
  const keywords = asStrings(config?.keywords);

  /** The session's own tokens: the four config fields, before any pack is added. */
  const own = new Set<string>();
  for (const field of fields) for (const token of tokenise(field)) own.add(token);
  for (const keyword of keywords) for (const token of tokenise(keyword)) own.add(token);

  const vocabulary = new Set<string>();
  for (const token of own) if (vocabularyAllows(token)) vocabulary.add(token);

  // §6: a matched pack's terms join the vocabulary. V1 ships none (D-039).
  for (const pack of selectPacks(own, packs)) {
    for (const term of asStrings(pack.terms)) {
      for (const token of tokenise(term)) if (vocabularyAllows(token)) vocabulary.add(token);
    }
  }

  const phrases: (readonly string[])[] = [];
  const seen = new Set<string>();
  for (const keyword of keywords) {
    const tokens = tokenise(keyword);
    if (tokens.length < 2) continue;
    const key = tokens.join(" ");
    if (seen.has(key)) continue;
    seen.add(key);
    phrases.push(Object.freeze(tokens));
  }

  return {
    vocabulary,
    phrases,
    mixedUse: mixedUseFor(asStrings(config?.allowedHosts)),
  };
}
