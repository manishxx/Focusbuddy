/**
 * Exclusion on the raw data (OBSERVATION_SPEC §3.1 step 4, FR-M6, AC-09).
 *
 * Runs on the URL and title *before* anything can be stored. A match means the
 * host is dropped and the in-memory `volatile` is dropped immediately, so a
 * sensitive title cannot reach even an in-memory classifier later.
 *
 * Exclusion beats everything, including an allowlist and a user override
 * (ARCHITECTURE §5.3). The data lives in `src/core/exclusions/`: `sensitive.ts`
 * is the single host source (Day 08), extended by `paths.ts` and `terms.ts`.
 *
 * The **fragment** is checked exactly like the path and the query (Day 09 review,
 * fault 1): a hash-routed SPA puts its real route there, so `bank.example/#/login`
 * and `x.example/#/search?q=depression` must be excluded. Paths are collapsed first
 * (fault 2), so `//login` and `/a/../login` cannot dodge a prefix-anchored match.
 */
import { isSensitivePath } from "../exclusions/paths";
import { isSensitiveHost } from "../exclusions/sensitive";
import { hasSensitiveTerm, isSearchPage } from "../exclusions/terms";
import { normaliseHost, type Normalised } from "./normalise";

export type ExclusionReason =
  "host" | "user_host" | "path" | "fragment_path" | "query_term" | "fragment_term" | "title_term";

/**
 * Why this page is excluded, or null. `title` is the raw tab title; `n` is the
 * normalised URL (decoded, lowercased path and query).
 */
export function exclusionReason(
  n: Normalised,
  title: string,
  userExclusions: readonly string[],
): ExclusionReason | null {
  const host = n.host;
  if (host !== undefined) {
    if (isSensitiveHost(host)) return "host";
    // The same subdomain rule as the bundled list, on normalised user hosts.
    const users = userExclusions.map((h) => normaliseHost(h)).filter((h) => h !== "");
    if (users.length > 0 && isSensitiveHost(host, users)) return "user_host";
  }
  if (isSensitivePath(n.path)) return "path";
  // A hash route is a path: `#/login` is a login page (fault 1).
  if (isSensitivePath(n.fragmentPath)) return "fragment_path";
  // A query string is user-typed text on any host, so terms are always checked there.
  if (hasSensitiveTerm(n.query)) return "query_term";
  // The whole fragment too, which covers both `#/search?q=<term>` and a bare `#<term>`.
  if (hasSensitiveTerm(n.fragment)) return "fragment_term";
  // A title is only searched for terms on a search or results page (§3.2), where the
  // title is the query ("<query> - Google Search") rather than a page name. A hash
  // route can make the page a search page just as a path can.
  if ((isSearchPage(host, n.path) || isSearchPage(host, n.fragmentPath)) && hasSensitiveTerm(title)) {
    return "title_term";
  }
  return null;
}

export function isExcludedPage(n: Normalised, title: string, userExclusions: readonly string[]): boolean {
  return exclusionReason(n, title, userExclusions) !== null;
}
