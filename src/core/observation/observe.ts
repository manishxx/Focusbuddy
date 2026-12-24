/**
 * The observation pipeline (OBSERVATION_SPEC §3.1, ARCHITECTURE §5.2 steps 1–7).
 *
 * `observe(raw, ctx) → ObservationResult`, pure and total: it never throws, and the
 * only thing it can hand back for storage is a tab id, a host, flags and a time.
 *
 * Privacy is structural here: `volatile` (the title and a path hint) is attached
 * only when the observation is *not* excluded, internal or ephemeral, and `host` is
 * dropped whenever any of those flags is set. Nothing derived from a title — not a
 * hash, not a prefix, not a length — is produced at all (D-028).
 */
import { isExcludedPage } from "./exclude";
import { ALLOWED_SCHEMES, normaliseParsed, parseUrl, pathHintOf } from "./normalise";
import { isPlaceholderTitle } from "./placeholder";
import type { DropReason, Observation, ObservationResult, ObserveContext, RawObservation } from "./types";

const drop = (why: DropReason): ObservationResult => ({ kind: "drop", why });

/** True when the URL is one of our own extension pages. */
function isOwnPage(url: string, ownExtensionOrigin: string): boolean {
  if (ownExtensionOrigin === "") return false;
  const origin = ownExtensionOrigin.endsWith("/") ? ownExtensionOrigin.slice(0, -1) : ownExtensionOrigin;
  return url === origin || url.startsWith(`${origin}/`);
}

export function observe(raw: RawObservation, ctx: ObserveContext): ObservationResult {
  const url = typeof raw.url === "string" ? raw.url : "";
  if (url.trim() === "") return drop("no_url");

  // ---- step 1: scheme gate ----
  const parsed = parseUrl(url);
  if (parsed === null) return drop("malformed_url");
  if (!ALLOWED_SCHEMES.includes(parsed.scheme)) return drop("unsupported_scheme");

  // ---- step 2: incognito (FR-M5), before any normalisation (§4) ----
  const ephemeral = raw.incognito === true;
  if (ephemeral && !ctx.incognitoMonitoring) return drop("incognito_off");

  // ---- step 3: normalise ----
  const n = normaliseParsed(parsed);
  if (!n.ok) return drop(n.why);
  const title = typeof raw.title === "string" ? raw.title : "";
  // An ephemeral observation never carries a host from here on (FR-M5, AC-21).
  const hostFromUrl = ephemeral ? undefined : n.value.host;

  // ---- step 4: exclusion on the raw data (FR-M6, AC-09) ----
  // Checked even for an ephemeral tab: the flags are honest about what the page was.
  const excluded = isExcludedPage(n.value, title, ctx.userExclusions);

  // ---- step 5: internal ----
  const internal = n.value.internal || isOwnPage(url, ctx.ownExtensionOrigin);

  // ---- step 6: placeholder (FR-M9, SD-5) ----
  const placeholder = isPlaceholderTitle(title, url, n.value.host);

  // ---- step 7: reduce for storage ----
  const hostless = excluded || internal || ephemeral;
  const host = hostless ? undefined : hostFromUrl;
  const obs: Observation = {
    tabId: raw.tabId,
    flags: { excluded, internal, placeholder, ephemeral },
    at: raw.at,
    ...(host !== undefined && { host }),
  };
  if (!hostless) {
    const pathHint = pathHintOf(n.value);
    obs.volatile = { title, ...(pathHint !== undefined && { pathHint }) };
  }
  return { kind: "observation", obs };
}

/**
 * The dedup key (§3.1 step 8). It **contains the title**, so it lives in the shell's
 * memory only and is never persisted or logged (D-028). Kept here because it is a
 * pure function of the observation.
 */
export function dedupKey(obs: Observation): string {
  const f = obs.flags;
  const flags = `${f.excluded ? "x" : "-"}${f.internal ? "i" : "-"}${f.placeholder ? "p" : "-"}${f.ephemeral ? "e" : "-"}`;
  const v = obs.volatile;
  return `${obs.tabId}|${obs.host ?? ""}|${flags}|${v?.title ?? ""}|${v?.pathHint ?? ""}`;
}
