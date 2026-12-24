/**
 * URL normalisation for the observation pipeline (OBSERVATION_SPEC §3.1 steps 1, 3, 5).
 *
 * `src/core` is pure (ADR-0001): its tsconfig has `types: []` and `lib: ["ES2023"]`,
 * so the `URL` constructor does not exist here. The spec's "a URL constructor failure
 * is `malformed_url`" is implemented with the hand-written parser below, which follows
 * the same shape: a scheme, an optional authority, a path, a query and a fragment.
 * It is deliberately strict — anything it cannot parse is `malformed_url`, which drops
 * the observation, so a parsing gap can never turn into a recorded host.
 *
 * Host rule (DATA_MODEL §8): lowercase, trailing dot removed, leading `www.` removed,
 * IDNs kept in their `xn--` ASCII form (no punycode library, no Unicode comparison),
 * IPv4 literals kept, IPv6 literals recorded without a host. The host normaliser itself
 * lives in `src/core/host.ts`, shared with the task parser so the two cannot disagree
 * (Day 09 review, fault 3).
 *
 * The **fragment** is parsed and normalised too (Day 09 review, fault 1): a hash-routed
 * SPA puts its real route there (`https://bank.example/#/login`), so the exclusion rules
 * must see it. Like the path and the query, it never leaves memory.
 */
import { normaliseHost } from "../host";
import { isValidHost } from "../storage/validate";

export { normaliseHost };

/** OBSERVATION_SPEC §3.1 step 1: the only schemes the pipeline looks at. */
export const ALLOWED_SCHEMES: readonly string[] = ["http", "https", "chrome-extension", "chrome", "about", "file"];

/** Schemes that never yield a site: a local file or a browser page (step 5). */
export const INTERNAL_SCHEMES: readonly string[] = ["chrome-extension", "chrome", "about", "file"];

/** `pathHint` is truncated to this many characters (step 3). */
export const PATH_HINT_MAX = 64;

export type ParsedUrl = {
  /** Lowercased, no trailing ":". */
  scheme: string;
  /** Raw authority (may be ""), before userinfo/port stripping. */
  authority: string;
  /** Raw path as written (not decoded). "" when there is none. */
  path: string;
  /** Raw query without the leading "?". "" when there is none. */
  query: string;
  /** Raw fragment without the leading "#". "" when there is none. */
  fragment: string;
};

const SCHEME_RE = /^([A-Za-z][A-Za-z0-9+.-]*):([\s\S]*)$/;
/** Characters that must never appear unescaped in an authority. */
const BAD_AUTHORITY = /[\s<>"`{}|\\^]/;

/** null when the string is not a URL this pipeline can reason about. */
export function parseUrl(raw: string): ParsedUrl | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 8_192) return null;
  const m = SCHEME_RE.exec(trimmed);
  if (m === null) return null;
  const scheme = (m[1] ?? "").toLowerCase();
  let rest = m[2] ?? "";
  let authority = "";
  if (rest.startsWith("//")) {
    rest = rest.slice(2);
    const cut = rest.search(/[/?#]/);
    authority = cut < 0 ? rest : rest.slice(0, cut);
    rest = cut < 0 ? "" : rest.slice(cut);
    if (BAD_AUTHORITY.test(authority)) return null;
  }
  const hash = rest.indexOf("#");
  const withoutHash = hash < 0 ? rest : rest.slice(0, hash);
  const q = withoutHash.indexOf("?");
  return {
    scheme,
    authority,
    path: q < 0 ? withoutHash : withoutHash.slice(0, q),
    query: q < 0 ? "" : withoutHash.slice(q + 1),
    fragment: hash < 0 ? "" : rest.slice(hash + 1),
  };
}

/**
 * Collapses a path so a prefix match cannot be dodged (Day 09 review, fault 2):
 * `//login`, `/./login` and `/a/../login` all become `/login`, which is what the
 * exclusion patterns are anchored against.
 */
export function collapsePath(path: string): string {
  if (path === "") return "";
  const out: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      out.pop();
      continue;
    }
    out.push(segment);
  }
  const trailing = path.endsWith("/") && out.length > 0 ? "/" : "";
  return `/${out.join("/")}${trailing}`;
}

/** A fragment split into its own path and query, for the exclusion rules. */
export function fragmentParts(fragment: string): { path: string; query: string } {
  if (fragment === "") return { path: "", query: "" };
  const q = fragment.indexOf("?");
  const rawPath = q < 0 ? fragment : fragment.slice(0, q);
  const query = q < 0 ? "" : fragment.slice(q + 1);
  return { path: collapsePath(decodeSafe(rawPath).toLowerCase()), query: decodeSafe(query).toLowerCase() };
}

/** The host part of an authority: userinfo and port removed, IPv6 reported as null. */
export function authorityHost(authority: string): string | null {
  const at = authority.lastIndexOf("@");
  const hostPort = at < 0 ? authority : authority.slice(at + 1);
  if (hostPort.startsWith("[")) return null; // IPv6 literal: no host (DATA_MODEL §8)
  const colon = hostPort.lastIndexOf(":");
  const bare = colon < 0 ? hostPort : hostPort.slice(0, colon);
  return bare;
}

/** Percent-decoding that never throws (a bad escape sequence keeps the raw text). */
export function decodeSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export type Normalised = {
  scheme: string;
  /** Absent for an internal scheme, an IPv6 literal or a host that fails the host rule. */
  host?: string;
  /** Decoded, lowercased, collapsed path; "" when there is none. Never persisted. */
  path: string;
  /** Decoded, lowercased query (no leading "?"); "" when there is none. Never persisted. */
  query: string;
  /** Decoded, lowercased fragment (no leading "#"); "" when there is none. Never persisted. */
  fragment: string;
  /** The fragment read as a hash route: its own path and query. Never persisted. */
  fragmentPath: string;
  fragmentQuery: string;
  /** True for every scheme that is not http(s), and for a host-less http(s) result. */
  internal: boolean;
};

export type NormaliseResult =
  { ok: true; value: Normalised } | { ok: false; why: "unsupported_scheme" | "malformed_url" };

/**
 * Step 3 and the host-less half of step 5, on an already parsed and scheme-gated
 * URL. Split out from `normalise` so the pipeline can run the incognito drop
 * (step 2) *before* any normalisation happens (OBSERVATION_SPEC §4).
 */
export function normaliseParsed(parsed: ParsedUrl): NormaliseResult {
  const path = collapsePath(decodeSafe(parsed.path).toLowerCase());
  const query = decodeSafe(parsed.query).toLowerCase();
  const fragment = decodeSafe(parsed.fragment).toLowerCase();
  const frag = fragmentParts(parsed.fragment);
  const parts = { path, query, fragment, fragmentPath: frag.path, fragmentQuery: frag.query };
  const internalScheme = INTERNAL_SCHEMES.includes(parsed.scheme);
  const hostless = { scheme: parsed.scheme, ...parts, internal: true } satisfies Normalised;
  // An internal scheme (chrome:, about:, file:, chrome-extension:) never yields a site.
  if (internalScheme) return { ok: true, value: hostless };
  const raw = authorityHost(parsed.authority);
  // An IPv6 literal is recorded without a host (DATA_MODEL §8) and counts as internal.
  if (raw === null) return { ok: true, value: hostless };
  const host = normaliseHost(raw);
  // http(s) with no usable host: a parse we do not trust, so nothing is recorded at all.
  if (host === "" || !isValidHost(host)) return { ok: false, why: "malformed_url" };
  return { ok: true, value: { scheme: parsed.scheme, host, ...parts, internal: false } };
}

/** Steps 1 and 3 together, for callers that have only the raw URL string. */
export function normalise(url: string): NormaliseResult {
  const parsed = parseUrl(url);
  if (parsed === null) return { ok: false, why: "malformed_url" };
  if (!ALLOWED_SCHEMES.includes(parsed.scheme)) return { ok: false, why: "unsupported_scheme" };
  return normaliseParsed(parsed);
}

/** The in-memory `pathHint`: the decoded path, truncated (step 3). */
export function pathHintOf(n: Normalised): string | undefined {
  if (n.path === "" || n.path === "/") return undefined;
  return n.path.slice(0, PATH_HINT_MAX);
}
