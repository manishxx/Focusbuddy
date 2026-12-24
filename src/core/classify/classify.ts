/**
 * The relevance classifier (CLASSIFIER_SPEC §3, ARCHITECTURE §5.3, FR-C1 to FR-C7).
 *
 * `classifyPage(obs, state, topic)` runs the ten steps in order and stops at the first
 * match. Day 09's `classifyPreliminary` (steps 1–3) is gone; this replaces it wholesale.
 *
 * Principles it resolves every judgement call by (§1):
 * 1. A wrong RELEVANT is worse than an UNCERTAIN — a missed distraction makes the
 *    product silently useless, while UNCERTAIN never starts drift (D-004).
 * 2. A wrong LIKELY_IRRELEVANT is worse than a wrong UNCERTAIN too, so it needs a
 *    positive reason: a distraction rule or a non-allowed host.
 * 3. The title is read in memory and never leaves it. The only title-dependent outputs
 *    are the enum `class` and the enum `reason` (D-028, DATA_MODEL invariant 1), which
 *    `tests/unit/classify/privacy.test.ts` asserts.
 * 4. Pure and **total**: no `chrome`, no DOM, no clock, no I/O, and it never throws for
 *    any input — emoji, 10,000 characters, lone surrogates, a hostile object.
 *
 * D-041 (spec v1.2) additions: the distraction phrase list has two tiers, and the weak
 * tier is licensed by the observed host being a distraction host; step 6 needs **two**
 * distinct vocabulary tokens on a distraction host that is not on the allowlist; an
 * allowlist entry needs at least two labels; an empty `titleSubstring` is skipped; and
 * the last-resort guard reports a diag code so a classifier bug in the field cannot read
 * as "the page had not loaded yet".
 *
 * Two resolutions of the spec, both carried over from v1.1:
 *
 * - **The second argument is the `ActiveState`, not the `ActiveSession`.** Step 4 reads
 *   `sessionOverrides`, which lives on `ActiveState` and not on `ActiveSession`, so the
 *   step is unreachable with the argument the spec names. The port keeps its
 *   two-argument shape and every call site keeps its arity; only the type widened.
 * - **A distraction *host* is skipped for a host on the allowlist.** §7 says the step
 *   order already guarantees this, but it only does for a non-mixed allowed host, which
 *   step 5 answers. On an allowlisted **mixed-use** host — the allowlisted YouTube of PRD
 *   Scenario B — step 5 does not fire, so the host arm would return LIKELY_IRRELEVANT
 *   and contradict AC-03 and the PRD's own "known limit (Scenario B): it falls into
 *   UNCERTAIN". Step 7's host arm is what gives a *non-allowed* distraction host the
 *   specific reason instead of step 9's generic one, which is the order note's own
 *   stated purpose ("step 7 before step 9").
 */
import { normaliseHost } from "../host";
import type { Classification, Observation } from "../observation/types";
import type { ActiveState } from "../types";
import { isDistractionHost, matchesDistractionPhrase } from "./distraction";
import type { TopicContext } from "./topic";
import { hasAnyPhrase, tokenise } from "./tokens";

const EMPTY_TOPIC: TopicContext = { vocabulary: new Set(), phrases: [], mixedUse: {} };

const high = (cls: Classification["class"], reason: Classification["reason"]): Classification => ({
  class: cls,
  reason,
  confidence: "high",
});

/**
 * The most specific allowed host matching `host`, or `undefined`. An allowed host matches
 * the observed host exactly or as a suffix label (`isSensitiveHost`'s rule), because the
 * parser puts registrable domains on the allowlist: a user who says "wikipedia" gets
 * `wikipedia.org` and then reads `en.wikipedia.org`. Without the subdomain rule the most
 * common allowlist entries would never match a page and the product would nudge people
 * off the very sites they named. The longest match wins, so a user who named a specific
 * subdomain gets that entry's `mixedUse` flag rather than its parent's.
 */
export function matchAllowedHost(host: string, allowed: readonly string[]): string | undefined {
  let best: string | undefined;
  for (const raw of allowed) {
    if (typeof raw !== "string") continue;
    const candidate = normaliseHost(raw);
    // D-041 m1: at least two labels, so an entry of `com` cannot vouch for every `.com`.
    if (candidate.length === 0 || !candidate.includes(".")) continue;
    if (host !== candidate && !host.endsWith(`.${candidate}`)) continue;
    if (best === undefined || candidate.length > best.length) best = candidate;
  }
  return best;
}

/** How many DISTINCT vocabulary tokens the title has, counting no further than `cap`. */
function countTokens(tokens: readonly string[], vocabulary: ReadonlySet<string>, cap: number): number {
  const hit = new Set<string>();
  for (const token of tokens) {
    if (!vocabulary.has(token)) continue;
    hit.add(token);
    if (hit.size >= cap) return hit.size;
  }
  return hit.size;
}

function decide(obs: Observation, state: ActiveState, topic: TopicContext): Classification {
  const flags = obs.flags;

  // Step 1: exclusion beats everything, an override included (OBSERVATION_SPEC §3.2).
  if (flags?.excluded === true) return high("EXCLUDED", "excluded");
  // Step 2: our own pages and the browser's pages are neutral.
  if (flags?.internal === true) return high("EXCLUDED", "internal");
  // Step 2a: a private window is time accounting only, never a judgement (FR-M5).
  if (flags?.ephemeral === true) return high("UNCERTAIN", "ephemeral");

  const title = typeof obs.volatile?.title === "string" ? obs.volatile.title : "";
  const host = typeof obs.host === "string" ? normaliseHost(obs.host) : "";
  // Step 3: nothing to judge yet — a placeholder title, no title at all, or (defensively)
  // no host, which `observe` only produces together with `internal`. Each of them is a
  // page that has not said what it is, and UNCERTAIN neither interrupts nor credits.
  if (flags?.placeholder === true || title.trim().length === 0 || host.length === 0) {
    return high("UNCERTAIN", "placeholder");
  }

  // Step 4: a session override the user created from an intervention ("This is relevant").
  const overrides = Array.isArray(state?.sessionOverrides) ? state.sessionOverrides : [];
  const lowerTitle = title.toLowerCase();
  for (const override of overrides) {
    if (typeof override?.host !== "string" || normaliseHost(override.host) !== host) continue;
    const substring = override.titleSubstring;
    if (substring === undefined || substring === null) return high("RELEVANT", "override");
    if (typeof substring !== "string") continue;
    // D-041 m3: an empty substring vouches for the whole host, which is not what the user
    // asked for. The validator blocks it today; step 4 is the one step that eats a
    // user-authored string, so it does not rely on that.
    if (substring.length === 0) continue;
    // Plain substring, case-insensitive, no regex (DATA_MODEL §2, AC-09).
    if (lowerTitle.includes(substring.toLowerCase())) return high("RELEVANT", "override");
  }

  const allowed = Array.isArray(state?.session?.allowedHosts) ? state.session.allowedHosts : [];
  const match = matchAllowedHost(host, allowed);
  const mixed = match === undefined ? false : topic.mixedUse[match] === true;

  // Step 5: a non-mixed allowed host is RELEVANT whatever its title says (FR-C3, AC-22).
  // This is what keeps a distraction phrase in the title of an allowed research site from
  // making it irrelevant.
  if (match !== undefined && !mixed) return high("RELEVANT", "allowed_host");

  const titleTokens = tokenise(title);
  const distractionHost = isDistractionHost(host);

  // Step 6: a vocabulary or phrase hit, on **any** host. Before step 7, so a task about
  // football is not nudged off a football page — which is what makes the rules usable for
  // any subject at all.
  //
  // D-041 R1: on a distraction host that is NOT on the allowlist, one vocabulary token is
  // not enough — it takes two distinct ones, or a phrase. A single token is too easily a
  // coincidence there: an objective merely mentioning football made "Top 10 Football Goals
  // 2026" a confident RELEVANT, principle 1's silent failure. An allowlisted host keeps
  // the single-token rule, so "research YouTube's recommendation algorithm" still works.
  // The accepted cost is a missed RELEVANT on a distraction host, which is UNCERTAIN or a
  // nudge, never silence.
  const needed = distractionHost && match === undefined ? 2 : 1;
  if (countTokens(titleTokens, topic.vocabulary, needed) >= needed || hasAnyPhrase(titleTokens, topic.phrases)) {
    return high("RELEVANT", "keyword");
  }

  // Step 7: a distraction rule. The strong phrase tier applies anywhere and the weak tier
  // only on a distraction host (§7); the host arm applies only to a host the user did not
  // allow (see the header).
  if (matchesDistractionPhrase(titleTokens, distractionHost) || (match === undefined && distractionHost)) {
    return high("LIKELY_IRRELEVANT", "distraction_rule");
  }

  // Step 8: an allowed mixed-use host with nothing above matched. `match !== undefined`
  // implies mixed-use here, because step 5 answered the non-mixed case.
  if (match !== undefined) return high("UNCERTAIN", "mixed_use_no_match");

  // Step 9: a host I was not told about and a title I recognise nothing in. The one
  // verdict reached purely by the absence of evidence, and so the one `low` confidence
  // (FR-C1, §4). Step 10 (optional AI) is not in V1 and has no hook (D-003, §9).
  return { class: "LIKELY_IRRELEVANT", reason: "not_allowed_no_match", confidence: "low" };
}

/**
 * The diag code the last-resort guard reports (D-041 m5). A `ReasonCode` is not the place
 * for it: the fallback verdict has to stay one of the ten steps' own, and the operator
 * needs to know the difference between "the page had not loaded yet" and "the classifier
 * threw". Diag entries are a code and a time, never user data (DATA_MODEL §8).
 */
export const CLASSIFY_FAILED_DIAG = "E_CLASSIFY_FAILED";

/**
 * The classifier. Total by construction and by this guard: the guard is unreachable for
 * any `Observation` the pipeline builds, and its fallback is the one verdict that neither
 * interrupts anyone nor credits a page (UNCERTAIN never starts drift, D-004).
 *
 * `onError` is an injected port, like `newId` on the reducer's context — core stays pure
 * and the shell decides what recording a code means. A throwing `onError` is swallowed:
 * nothing may make the classifier itself throw.
 */
export function classifyPage(
  obs: Observation,
  state: ActiveState,
  topic: TopicContext = EMPTY_TOPIC,
  onError?: (code: string) => void,
): Classification {
  try {
    return decide(obs, state, topic);
  } catch {
    if (onError !== undefined) {
      try {
        onError(CLASSIFY_FAILED_DIAG);
      } catch {
        // A diag hook must never fail a classification.
      }
    }
    return high("UNCERTAIN", "placeholder");
  }
}
