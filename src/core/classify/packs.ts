/**
 * Topic packs (CLASSIFIER_SPEC §6, D-039, OQ-3 closed).
 *
 * A pack is `{ id, aliases, terms }`. Its `aliases` are matched against the session's
 * own tokens with the §5 matcher; a matched pack's `terms` are tokenised into the topic
 * vocabulary.
 *
 * **V1 bundles no packs.** The registry ships empty, with the loader, the selection rule,
 * their tests and the size budget. A pack's term list is editorial content, and a wrong
 * term produces a confident wrong RELEVANT — the one failure direction that silently
 * defeats the product, because the user drifts and nothing says anything (principle 1).
 * An empty registry leaves PRD Scenario B at UNCERTAIN, which the PRD already records as
 * a known limit and which never interrupts anyone. Adding a pack later is data.
 */
import { hasAllTokens, tokenise } from "./tokens";

export type TopicPack = {
  /** Stable id, for logs and tests. Never user data. */
  id: string;
  /** Subject names that select this pack, matched against the session's own tokens. */
  aliases: readonly string[];
  /** Vocabulary contributed when the pack is selected. */
  terms: readonly string[];
};

/** §6 size budget: at most 200 terms in a pack. */
export const PACK_TERM_LIMIT = 200;
/** §6 size budget: at most 20 KB uncompressed for the whole registry. */
export const PACK_REGISTRY_BYTE_LIMIT = 20 * 1024;

/** V1: empty on purpose (D-039). The loader and its tests ship; the content does not. */
export const TOPIC_PACKS: readonly TopicPack[] = Object.freeze([]);

/**
 * The selection rule: a pack is selected when **any** of its aliases matches the
 * session's own tokens. A single-token alias matches when that token is present; a
 * multi-token alias matches when **all** of its tokens are present, because the
 * session's tokens are a set (the four config fields have no one meaningful order), so a
 * consecutive run cannot be asked for here.
 */
export function selectPacks(
  sessionTokens: ReadonlySet<string>,
  packs: readonly TopicPack[] = TOPIC_PACKS,
): TopicPack[] {
  const out: TopicPack[] = [];
  for (const pack of packs) {
    for (const alias of pack.aliases) {
      if (hasAllTokens(tokenise(alias), sessionTokens)) {
        out.push(pack);
        break;
      }
    }
  }
  return out;
}

/** UTF-8 byte length, without `TextEncoder` (core has no DOM or Node globals). */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code < 0x10000) bytes += 3;
    else bytes += 4;
  }
  return bytes;
}

/** The registry's uncompressed size, as the budget measures it. */
export function registryBytes(packs: readonly TopicPack[] = TOPIC_PACKS): number {
  return utf8Length(JSON.stringify(packs));
}

/**
 * The §6 budget as a function, so the budget test is about the **rule** and not only
 * about today's empty registry: `tests/unit/classify/packs.test.ts` feeds it an
 * over-sized pack and an over-sized registry and asserts it complains, then asserts it
 * is silent about `TOPIC_PACKS`.
 */
export function packRegistryErrors(packs: readonly TopicPack[] = TOPIC_PACKS): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  for (const pack of packs) {
    if (pack.id.length === 0) errors.push("pack:empty_id");
    if (ids.has(pack.id)) errors.push(`pack:duplicate_id:${pack.id}`);
    ids.add(pack.id);
    if (pack.aliases.length === 0) errors.push(`pack:no_aliases:${pack.id}`);
    if (pack.terms.length > PACK_TERM_LIMIT) errors.push(`pack:too_many_terms:${pack.id}`);
  }
  if (registryBytes(packs) > PACK_REGISTRY_BYTE_LIMIT) errors.push("registry:too_large");
  return errors;
}
