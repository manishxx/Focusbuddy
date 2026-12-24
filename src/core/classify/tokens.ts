/**
 * The **one** tokeniser (CLASSIFIER_SPEC §5), used by the topic vocabulary, the keyword
 * phrases, the pack aliases and the distraction rules alike. Two implementations of this
 * would be the Day 09 `www.`-stripping bug again (D-031), so everything that compares
 * words goes through `tokenise`.
 *
 * Rules, in order:
 * - Unicode NFKC, then lower case.
 * - Split on anything that is not a letter or a digit, so `gpt-4` and `gpt 4` agree.
 * - Drop tokens shorter than 3 characters, **except pure-digit tokens of 2+ digits**
 *   (see `KEEP_SHORT_DIGITS` below), and drop a small closed stopword list.
 * - Suffix-strip: at most one plural rule (`ies → y`, `sses → ss`, `es` after a sibilant,
 *   `s` but not `ss`) and then at most one of `ing`, `ed`, `er`, `ly`, longest first. If a
 *   strip would leave a stem shorter than 3 characters, the **original token is kept**
 *   rather than the stem (spec v1.3), so "ties" does not become a 2-letter match target
 *   and "bus" does not disappear. See `SUFFIXES` for why the plural strip is not the one
 *   strip.
 *
 *   **Keeping the original cannot create a false merge.** The kept token is the literal
 *   word, which is at least as specific as any stem of itself and strictly more specific
 *   than the short stem that was rejected, so nothing is shortened and no two different
 *   words are brought together that the stems kept apart. Two tokens still collide only
 *   when the literal words are equal, or when another word's stem equals this literal
 *   word — and that second case is the intended merge (`buses → bus`, `busing → bus`
 *   meeting a literal `bus`), not an accident. Since the previous behaviour produced no
 *   token at all, every change here is from "no match" to "a literal match, or still no
 *   match".
 *
 *   Residue, accepted: a word whose stem collapses below 3 characters keeps its literal
 *   form, and so does its plural when that collapses too, so the pair does not meet —
 *   `tie`/`ties` (`ies → y` leaves the 2-character `ty`), and likewise `bed`/`beds`,
 *   `ring`/`rings`, `tier`/`tiers`. Each of those used to produce nothing at all, so this
 *   is strictly more matching than before: a missed match in a rare shape, never a wrong
 *   one.
 * - A match is a whole stemmed token, never a substring ("cart" must not match
 *   "Descartes"); a phrase matches as a run of consecutive stemmed tokens.
 *
 * It is deliberately crude and is not a stemmer in the linguistic sense. It exists so
 * that "recognising patterns" and "pattern recognition" meet.
 *
 * Pure and total: no clock, no `chrome`, no DOM, and it never throws for any input —
 * emoji, 10,000 characters, lone surrogates and non-strings all return a token list.
 */

/**
 * Longest work bound: a title past this is truncated before tokenising.
 *
 * It exists for §9's premise, not only for totality. Tokenising is linear, but a
 * 10,000-character title still measured 1.2 ms per call — above the "well under 1 ms"
 * the spec rejected FR-C5's cache on. Real page titles are tens of characters; 2,000 is
 * already far past any of them. The cost of the cap is that a vocabulary word past
 * character 2,000 of a title is not seen, which `tests/unit/classify/bench.test.ts`
 * records alongside the measurement.
 */
export const TOKENISE_MAX_CHARS = 2_000;

/** The minimum length of a kept token, and of a kept stem. */
export const MIN_TOKEN_CHARS = 3;

/**
 * Pure-digit tokens of 2+ digits survive the length rule, because "top 10" is the
 * entertainment pattern CLASSIFIER_SPEC §7 names first and it is two tokens, one of
 * which is "10". Single digits do not: "chapters 1-4" must not put "1" and "4" into a
 * vocabulary where any title containing a 4 becomes a confident RELEVANT (principle 1).
 * `topic.ts` tightens this further for the vocabulary side.
 */
export const KEEP_SHORT_DIGITS = 2;

/**
 * A small closed list: function words that would otherwise match anything. Filtered
 * **before** stemming (so "these" never becomes the junk stem "thes") and again after.
 * Words shorter than `MIN_TOKEN_CHARS` are already dropped by the length rule, so only
 * 3+ letter words need to appear here.
 */
export const STOPWORDS: ReadonlySet<string> = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "these",
  "those",
  "into",
  "onto",
  "your",
  "yours",
  "you",
  "are",
  "was",
  "were",
  "has",
  "have",
  "had",
  "but",
  "not",
  "all",
  "any",
  "can",
  "could",
  "would",
  "should",
  "will",
  "its",
  "his",
  "her",
  "him",
  "she",
  "they",
  "them",
  "their",
  "our",
  "ours",
  "out",
  "about",
  "over",
  "under",
  "than",
  "then",
  "there",
  "here",
  "been",
  "being",
  "more",
  "most",
  "some",
  "such",
  "only",
  "also",
  "just",
  "very",
  "how",
  "what",
  "when",
  "where",
  "which",
  "who",
  "whom",
  "why",
  "does",
  "did",
  "done",
  "doing",
  "via",
  "per",
  "etc",
  "too",
  "own",
  "off",
  "yet",
  "while",
  "because",
  "between",
  "both",
  "each",
  "other",
  "others",
]);

/**
 * Suffix rules in two groups: the plural group, then the rest. Longest first inside each
 * group, and **at most one rule from each group** applies.
 *
 * CLASSIFIER_SPEC §5 says "applied once". Taken literally the plural and the singular of
 * the commonest English noun ending do not meet, which is the one thing §5 says the
 * tokeniser exists for: "chapters" takes the `s` rule and becomes `chapter`, while
 * "chapter" takes the `er` rule and becomes `chapt`, so a keyword "chapter" never matches
 * a title "chapters". Same for computer/computers, reader/readers, teacher/teachers. The
 * plural strip therefore does not consume the one strip. Reported to the architect.
 */
const PLURAL_SUFFIXES: readonly (readonly [string, string])[] = [
  ["sses", "ss"],
  ["ies", "y"],
  ["es", ""],
  ["s", ""],
];

/**
 * The `es` rule (D-041 m2) applies only after a sibilant — `s`, `x`, `z`, `ch`, `sh` —
 * which is where English actually uses `-es`: boxes, dishes, watches, buses, quizzes.
 *
 * The ruling asked for "the ≥3-char and non-vowel guard". A plain non-vowel guard is
 * wrong, and in the same way `er` was: "pages" would become `pag` while "page" stays
 * `page`, and "names" would become `nam` while "name" stays `name` — new
 * singular/plural divergences, which is the defect the rule exists to remove. The
 * sibilant test creates none of that kind: boxes/box, dishes/dish and watches/watch all
 * meet, and page/pages and name/names fall through to the bare `s` as before. Reported.
 *
 * Residue, accepted and not worth a dictionary: a doubled consonant before `-es` is
 * indistinguishable from a stem that ends in one, so quizzes/quiz diverge (a `zzes → z`
 * rule would only move the divergence to buzzes/buzz).
 */
const SIBILANT_BEFORE_ES = /(?:[sxz]|ch|sh)$/;

/** True when `word` ends in `es` that is a plural ending rather than part of the stem. */
function hasPluralEs(word: string): boolean {
  if (!word.endsWith("es")) return false;
  const stem = word.slice(0, -2);
  return stem.length >= MIN_TOKEN_CHARS && SIBILANT_BEFORE_ES.test(stem);
}
const SUFFIXES: readonly (readonly [string, string])[] = [
  ["ing", ""],
  ["ed", ""],
  ["er", ""],
  ["ly", ""],
];

function stripOne(word: string, rules: readonly (readonly [string, string])[]): string {
  for (const [suffix, replacement] of rules) {
    if (!word.endsWith(suffix)) continue;
    if (suffix === "s" && word.endsWith("ss")) continue;
    if (suffix === "es" && !hasPluralEs(word)) continue;
    return word.slice(0, word.length - suffix.length) + replacement;
  }
  return word;
}

const DIGITS = /^[0-9]+$/;
const SEPARATORS = /[^\p{L}\p{N}]+/u;

const isDigits = (token: string): boolean => DIGITS.test(token);

/** True for a token the length rule keeps (either long enough, or 2+ digits). */
export function keepsLength(token: string): boolean {
  if (token.length >= MIN_TOKEN_CHARS) return true;
  return isDigits(token) && token.length >= KEEP_SHORT_DIGITS;
}

/**
 * Suffix stripping, once, longest suffix first. `s` never strips `ss` ("class" stays
 * "class"), and the result is returned even when it is too short — the caller decides
 * (see `tokenise`, which discards a stem under `MIN_TOKEN_CHARS`).
 */
export function stem(word: string): string {
  if (isDigits(word)) return word;
  return stripOne(stripOne(word, PLURAL_SUFFIXES), SUFFIXES);
}

/** NFKC, guarded: a lone surrogate is passed through rather than thrown over. */
function normaliseText(text: string): string {
  try {
    return text.normalize("NFKC").toLowerCase();
  } catch {
    return text.toLowerCase();
  }
}

/**
 * Text → stemmed tokens, in order (the order is what makes phrase runs possible).
 * Never throws; a non-string returns `[]`.
 */
export function tokenise(text: unknown): string[] {
  if (typeof text !== "string" || text.length === 0) return [];
  const source = text.length > TOKENISE_MAX_CHARS ? text.slice(0, TOKENISE_MAX_CHARS) : text;
  const out: string[] = [];
  for (const raw of normaliseText(source).split(SEPARATORS)) {
    if (raw.length === 0) continue;
    if (!keepsLength(raw)) continue;
    if (STOPWORDS.has(raw)) continue;
    const stemmed = stem(raw);
    // Spec v1.3: a strip that would leave a stem under `MIN_TOKEN_CHARS` keeps the
    // ORIGINAL token instead of discarding it. `bus` used to vanish from the vocabulary
    // altogether — the `s` strip leaves `bu` — so a keyword the user typed themselves
    // matched nothing and every page about it fell to step 9, the interruption direction.
    // Now `bus → bus` and `buses → bus` (the `-es` rule leaves a 3-character stem), and
    // the two meet. See the module header for why no false merge is possible.
    if (!keepsLength(stemmed)) {
      out.push(raw);
      continue;
    }
    if (STOPWORDS.has(stemmed)) continue;
    out.push(stemmed);
  }
  return out;
}

/** The same tokens as a set, for whole-token membership tests. */
export function tokenSet(text: unknown): Set<string> {
  return new Set(tokenise(text));
}

/** True when any of `tokens` is in `vocabulary` (whole stemmed tokens, never substrings). */
export function hasToken(tokens: readonly string[], vocabulary: ReadonlySet<string>): boolean {
  for (const token of tokens) if (vocabulary.has(token)) return true;
  return false;
}

/** True when `phrase` occurs in `tokens` as a run of consecutive tokens. */
export function hasPhrase(tokens: readonly string[], phrase: readonly string[]): boolean {
  if (phrase.length === 0 || phrase.length > tokens.length) return false;
  for (let i = 0; i + phrase.length <= tokens.length; i++) {
    let hit = true;
    for (let j = 0; j < phrase.length; j++) {
      if (tokens[i + j] !== phrase[j]) {
        hit = false;
        break;
      }
    }
    if (hit) return true;
  }
  return false;
}

/** True when any phrase occurs as a consecutive run. */
export function hasAnyPhrase(tokens: readonly string[], phrases: readonly (readonly string[])[]): boolean {
  for (const phrase of phrases) if (hasPhrase(tokens, phrase)) return true;
  return false;
}

/** True when every token of `phrase` is present in `tokens` (order ignored) — pack aliases. */
export function hasAllTokens(phrase: readonly string[], tokens: ReadonlySet<string>): boolean {
  if (phrase.length === 0) return false;
  for (const token of phrase) if (!tokens.has(token)) return false;
  return true;
}
