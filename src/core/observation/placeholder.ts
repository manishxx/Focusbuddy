/**
 * Placeholder titles (OBSERVATION_SPEC §3.1 step 6, FR-M9, SD-5).
 *
 * A placeholder title means "the page has not told us what it is yet": the tab is
 * loading, or an SPA has swapped the URL before the title. It does **not** drop the
 * host — a placeholder on an allowed host still accounts time — and it is
 * re-evaluated on the next title update, which the listener set guarantees.
 */

/** Titles Chrome and sites show while loading. */
export const LOADING_TITLES: readonly string[] = Object.freeze([
  "about:blank",
  "new tab",
  "untitled",
  "loading…",
  "loading...",
  "loading",
  "…",
  "...",
]);

/** The URL with its scheme (and any `//`) removed. */
function withoutScheme(url: string): string {
  return url.replace(/^[A-Za-z][A-Za-z0-9+.-]*:(\/\/)?/, "");
}

const trimSlash = (s: string): string => (s.length > 1 && s.endsWith("/") ? s.slice(0, -1) : s);

/**
 * m13: a title of nothing but zero-width characters renders as empty, so it is a
 * placeholder like any other blank title. Stripped: ZWSP/ZWNJ/ZWJ (U+200B–U+200D),
 * the word joiner (U+2060), the BOM (U+FEFF) and the soft hyphen (U+00AD).
 */
// Written as an alternation: a character class holding both ZWNJ and ZWJ reads as a
// joiner sequence (no-misleading-character-class).
const INVISIBLE = /\u00AD|\u200B|\u200C|\u200D|\u2060|\uFEFF/gu;

export function stripInvisible(s: string): string {
  return s.replace(INVISIBLE, "").trim();
}

/**
 * `host` is the normalised host (no `www.`), `rawHost` the host as the URL wrote it.
 * Both are optional: an internal or host-less page can still have a placeholder title.
 */
export function isPlaceholderTitle(title: string, url: string, host?: string): boolean {
  const t = stripInvisible(title);
  if (t === "") return true;
  const lower = t.toLowerCase();
  if (LOADING_TITLES.includes(lower)) return true;
  const u = url.trim().toLowerCase();
  if (trimSlash(lower) === trimSlash(u)) return true;
  if (trimSlash(lower) === trimSlash(withoutScheme(u))) return true;
  if (host !== undefined && host !== "") {
    if (lower === host || lower === `www.${host}`) return true;
    // A bare site name: the first host label on its own, with no other word.
    const label = host.split(".")[0] ?? "";
    if (label !== "" && !/\s/.test(lower) && lower === label) return true;
  }
  return false;
}
