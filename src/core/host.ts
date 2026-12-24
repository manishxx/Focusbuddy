/**
 * Host normalisation — the **single** definition, shared by the task parser
 * (PARSER_SPEC §5) and the observation pipeline (OBSERVATION_SPEC §3.1 step 3).
 *
 * It lives here, outside both, because the two must agree exactly: a host the parser
 * puts on the allowlist has to equal the host the pipeline observes, or allowlist
 * matching silently fails (Day 09 review, fault 3). It used to exist twice, and the
 * two copies disagreed on `www.www.x.com` and both mangled short hosts.
 *
 * Rules:
 * - trimmed and lowercased;
 * - every trailing dot removed (`a.com.` → `a.com`);
 * - a leading `www.` removed **repeatedly, but only while the remainder still has at
 *   least two labels**, so `www.www.x.com` → `x.com` while `www.com` stays `www.com`
 *   (a real registrable domain) and `www.` stays `www`.
 *
 * IDNs keep their `xn--` ASCII form: no punycode library, no Unicode comparison.
 * Pure: no clock, no `chrome`, no DOM.
 */

const labels = (host: string): number => host.split(".").length;

export function normaliseHost(raw: string): string {
  let host = raw.toLowerCase().trim();
  while (host.endsWith(".")) host = host.slice(0, -1);
  while (host.startsWith("www.") && labels(host.slice(4)) >= 2) host = host.slice(4);
  return host;
}
