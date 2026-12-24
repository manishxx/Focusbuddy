/**
 * Distraction rules (CLASSIFIER_SPEC §7): an entertainment phrase list in two tiers and a
 * host list. All of it is data, all of it is matched with the §5 tokeniser, and all of it
 * is testable alone.
 *
 * **Two tiers (D-041 M2).** A **strong** phrase fires on any host. A **weak** one fires
 * only when the observed host is a distraction host, allowlisted or not. The weak tier
 * exists because the commonest listicle form, `top N`, is also the commonest legitimate
 * one in technical reading — "OWASP Top 10" and "Top 100 most cited papers" are work —
 * while PRD Scenario C is literally "Top 10 Football Goals" on allowlisted YouTube, so
 * the phrase cannot simply be dropped. Gating it on the host separates the two at no cost
 * to Scenario C, because `youtube.com` is a distraction host. It is also what makes the
 * host list load-bearing in the safe direction: the host arm alone could never change a
 * class (it fires only off the allowlist, where step 9 returns the same
 * LIKELY_IRRELEVANT), so licensing the weak tier is now what the list is for.
 *
 * Authoring rules, enforced by `phraseAuthoringErrors` and asserted by the tests:
 * - A phrase must be **multi-token after tokenising, or a single token that is not a
 *   common title word**. Bare "goals" would fire on "OKR goals for Q1", "match" on
 *   "pattern match", "live" on "live reload". That is the Day 09 term-list lesson
 *   (D-033) applied to a new list, and it is why six patterns the spec's own examples
 *   named are not here in the form they were written:
 *   - "top 10" is here, as the two tokens `top` + `10`, and is **weak**;
 *   - "highlights" is not here bare — it stems to `highlight`, which also comes from
 *     "highlighting", so it would fire on "Syntax highlighting in VS Code" and on
 *     "Highlights of the paper". It is here only in multi-token forms;
 *   - "reaction" is not here bare — "Reaction kinetics" is a study page. It is here only
 *     as "reaction video" / "fan reaction";
 *   - "tier list" is not here, but no longer for the reason v1.2 gave. That reason was
 *     that the §5 `er` rule left the discarded 2-letter "ti"; spec v1.3 keeps the original
 *     token when a strip goes too short, so "tier list" is representable again and the
 *     authoring rule would accept it as a weak-tier phrase. It stays out because it is
 *     editorial content that arrived after the day's independent review, and an unreviewed
 *     entry in this list is exactly the thing the review existed to catch (D-043). The
 *     cost is one missed signal on a distraction host, where several other phrases already
 *     fire;
 *   - bare "trailer", "unboxing" and "bloopers" stem to `trail`, `unbox` and `bloop`, so
 *     they fired on "Audit trail - Wikipedia", "Trailing stop" and "Boxing and unboxing
 *     in C#". Their **stems are in `COMMON_TITLE_WORDS`**, so the authoring rule now
 *     rejects the bare forms rather than being silent about them — the rule is supposed
 *     to be what stops this, not a reviewer;
 *   - "gossip" is dropped outright rather than weakened: "gossip protocol" is standard
 *     distributed-systems vocabulary, and reddit — where a developer would read about it
 *     — is itself a distraction host, so the weak tier would not have saved it.
 * - A distraction **host** only decides for a host the user did **not** allow. See
 *   `classify.ts` step 7: on an allowlisted mixed-use host (the allowlisted YouTube of
 *   PRD Scenario B) the host arm would contradict AC-03, so it is skipped there.
 */
import { hasAnyPhrase, tokenise } from "./tokens";

/**
 * Common words a single-token phrase may not be. Not a stopword list (these are content
 * words that appear in ordinary study and work titles); it exists so that the authoring
 * rule is a check and not a comment. Stored stemmed, as the tokeniser would produce them.
 */
export const COMMON_TITLE_WORDS: ReadonlySet<string> = new Set([
  "goal",
  "match",
  "live",
  "top",
  "best",
  "new",
  "show",
  "play",
  "watch",
  "video",
  "game",
  "music",
  "fun",
  "list",
  "full",
  "free",
  "look",
  "time",
  "day",
  "week",
  "year",
  "part",
  "season",
  "episode",
  "story",
  "news",
  "world",
  "record",
  "star",
  "fan",
  "club",
  "team",
  "player",
  "stream",
  "channel",
  "post",
  "page",
  "home",
  // Words that read as entertainment but are ordinary study and work words too — the
  // reason three of the spec's own example phrases are only here in multi-token form.
  "highlight",
  "reaction",
  "compilation",
  "walkthrough",
  "moment",
  "scene",
  "review",
  "tutorial",
  "guide",
  "lesson",
  "course",
  "class",
  "chapter",
  "note",
  "paper",
  "clip",
  // D-041 M1: the stems of the three bare forms the review killed — `trailer` → `trail`
  // ("Audit trail", "Trailing stop"), `unboxing` → `unbox` ("Boxing and unboxing in C#"),
  // `bloopers` → `bloop`. Listing them here is what makes `phraseAuthoringErrors` REJECT
  // the bare forms, instead of the rule being silent and a reviewer catching it.
  "trail",
  "unbox",
  "bloop",
]);

/**
 * Strong patterns: specific enough to fire on any host (§7).
 *
 * Raw strings; they are tokenised once below, so a phrase and a title are compared
 * through the same tokeniser (D-031).
 */
export const STRONG_DISTRACTION_PHRASES: readonly string[] = Object.freeze([
  // long-form entertainment
  "full episode",
  "full movie",
  "full album",
  "season finale",
  "episode recap",
  // clip culture
  "funny moments",
  "funny fails",
  "best moments",
  "fail compilation",
  "epic fail",
  "try not to laugh",
  // sport and game clips
  "match highlights",
  "game highlights",
  "season highlights",
  "game walkthrough",
  "gameplay walkthrough",
  // reaction and promo
  "reaction video",
  "fan reaction",
  "official trailer",
  "movie trailer",
  "unboxing video",
  // single tokens that are not common title words
  "speedrun",
  "vlog",
  "asmr",
  "prank",
]);

/**
 * Weak patterns: fire **only when the observed host is a distraction host** (D-041 M2).
 * Each of these has a common legitimate reading in technical or academic titles —
 * "OWASP Top 10", "Full match (regular expressions)", "Let players rejoin", "Behind the
 * scenes of the compiler", "Montage (film editing)" — and the host is what tells the two
 * apart.
 */
export const WEAK_DISTRACTION_PHRASES: readonly string[] = Object.freeze([
  "top 10",
  "top 20",
  "top 25",
  "top 50",
  "top 100",
  "full match",
  "let's play",
  "behind the scenes",
  "live stream",
  "music video",
  "memes",
  "montage",
  // `gameplay` is weak rather than strong: it stems to the same token as "gameplayer"
  // and "gameplaying", the `trailer → trail` shape again, and a gaming title is almost
  // always on a distraction host anyway, so the host gate costs it nothing. The ruling
  // listed it as strong; this is the only place I moved one, and it is in the safe
  // direction (principle 2). "gameplay walkthrough" stays strong.
  "gameplay",
  "celebrity",
  "sitcom",
]);

/** Both tiers, for the authoring check and for tests that do not care about the tier. */
export const DISTRACTION_PHRASES: readonly string[] = Object.freeze([
  ...STRONG_DISTRACTION_PHRASES,
  ...WEAK_DISTRACTION_PHRASES,
]);

/** Tokenises a phrase list into stemmed token runs, de-duplicated. */
function phraseTokens(phrases: readonly string[]): readonly (readonly string[])[] {
  const seen = new Set<string>();
  const out: (readonly string[])[] = [];
  for (const phrase of phrases) {
    const tokens = tokenise(phrase);
    if (tokens.length === 0) continue;
    const key = tokens.join(" ");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(Object.freeze(tokens));
  }
  return Object.freeze(out);
}

export const STRONG_PHRASE_TOKENS = phraseTokens(STRONG_DISTRACTION_PHRASES);
export const WEAK_PHRASE_TOKENS = phraseTokens(WEAK_DISTRACTION_PHRASES);
/** Every phrase, both tiers. Used by the authoring tests, never by a classification. */
export const DISTRACTION_PHRASE_TOKENS = phraseTokens(DISTRACTION_PHRASES);

/**
 * The obvious video, social and game-streaming hosts. Normalised exactly as
 * `src/core/host.ts` produces them (lower case, no `www.`), matched with the subdomain
 * rule, so `m.youtube.com` and `old.reddit.com` are covered.
 *
 * Study-shaped video hosts are deliberately absent: `vimeo.com` carries lectures and
 * conference talks, and a distraction verdict interrupts someone who was working.
 */
export const DISTRACTION_HOSTS: readonly string[] = Object.freeze([
  "youtube.com",
  "youtu.be",
  "netflix.com",
  "hulu.com",
  "disneyplus.com",
  "primevideo.com",
  "max.com",
  "dailymotion.com",
  "twitch.tv",
  "kick.com",
  "tiktok.com",
  "instagram.com",
  "facebook.com",
  "snapchat.com",
  "reddit.com",
  "twitter.com",
  "x.com",
  "tumblr.com",
  "pinterest.com",
  "9gag.com",
  "imgur.com",
  "buzzfeed.com",
  "roblox.com",
  "steampowered.com",
  "epicgames.com",
  "soundcloud.com",
  "spotify.com",
]);

/** True for a distraction host and for any subdomain of one (the `isSensitiveHost` rule). */
export function isDistractionHost(host: string, hosts: readonly string[] = DISTRACTION_HOSTS): boolean {
  if (host.length === 0) return false;
  return hosts.some((h) => host === h || host.endsWith(`.${h}`));
}

/**
 * True when a title's tokens contain an entertainment phrase as a consecutive run.
 *
 * `onDistractionHost` licenses the weak tier: pass `isDistractionHost(host)`. The strong
 * tier always applies.
 */
export function matchesDistractionPhrase(titleTokens: readonly string[], onDistractionHost = false): boolean {
  if (hasAnyPhrase(titleTokens, STRONG_PHRASE_TOKENS)) return true;
  return onDistractionHost && hasAnyPhrase(titleTokens, WEAK_PHRASE_TOKENS);
}

/**
 * The authoring rule as a function, so the list is checked and not merely commented.
 * `tests/unit/classify/distraction.test.ts` asserts it rejects "goals", "match" and
 * "live", and that it is silent about `DISTRACTION_PHRASES`.
 */
export function phraseAuthoringErrors(phrases: readonly string[] = DISTRACTION_PHRASES): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const phrase of phrases) {
    const tokens = tokenise(phrase);
    if (tokens.length === 0) {
      errors.push(`phrase:empty:${phrase}`);
      continue;
    }
    const key = tokens.join(" ");
    if (seen.has(key)) errors.push(`phrase:duplicate:${phrase}`);
    seen.add(key);
    const only = tokens.length === 1 ? tokens[0] : undefined;
    if (only !== undefined && COMMON_TITLE_WORDS.has(only)) errors.push(`phrase:single_common_word:${phrase}`);
  }
  return errors;
}
