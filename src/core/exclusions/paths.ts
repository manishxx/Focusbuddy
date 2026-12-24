/**
 * Sensitive path prefixes, sensitive on *any* host (OBSERVATION_SPEC §3.2).
 *
 * These are the auth, account, payment and privacy-settings areas of a site. A
 * false positive here is **safe**: it only means "do not record this page", so the
 * list errs wide. A false negative means a login or checkout page is recorded with
 * its host, which is exactly what FR-M6 / AC-09 forbid.
 *
 * Matching is on the **decoded, lowercased, collapsed** path, at **any** segment, with
 * `/` and `.` the only segment terminators (D-033): `/login` matches `/login`,
 * `/en/login`, `/login/step2` and `/login.php`, but not `/loginhelp` and not
 * `/login-step2`. The caller collapses `//`, `/./` and `/../` first (`collapsePath` in
 * `../observation/normalise.ts`), so `//login` cannot dodge the anchor.
 *
 * Both the plural and the hyphenated forms sites actually use are listed, because the
 * segment rule does not generalise across them: `/checkout` does **not** match
 * Shopify's real `/checkouts/<id>` (Day 09 review, fault 4), and `/password` does not
 * reach `/password-reset`. Each real form is therefore its own entry.
 *
 * Pure data: no clock, no `chrome`, no DOM.
 */

export const SENSITIVE_PATH_PREFIXES: readonly string[] = Object.freeze([
  // ---- authentication and identity ----
  "/login",
  "/log-in",
  "/signin",
  "/sign-in",
  "/signon",
  "/wp-login", // WordPress serves /wp-login.php; the stem rule covers the extension
  "/signup",
  "/sign-up",
  "/register",
  "/oauth",
  "/auth",
  "/sso",
  "/saml",
  "/2fa",
  "/mfa",
  "/otp",
  "/totp",
  "/two-factor",
  "/verify",
  // ---- credentials ----
  "/password",
  "/passwords",
  "/password-reset",
  "/reset-password",
  "/change-password",
  "/new-password",
  "/update-password",
  "/forgot-password",
  "/forgot",
  // ---- payment and money (the plural forms are the common ones in the wild) ----
  "/checkout",
  "/checkouts", // Shopify's real checkout path: /checkouts/<id>
  "/cart",
  "/carts",
  "/basket",
  "/pay",
  "/payment",
  "/payments",
  "/payment-method",
  "/payment-methods",
  "/billing",
  "/invoice",
  "/invoices",
  "/order",
  "/orders",
  "/subscription",
  "/subscriptions",
  "/wallet",
  "/bank",
  "/banking",
  "/transfer",
  "/transfers",
  "/transaction",
  "/transactions",
  "/statement",
  "/statements",
  // ---- account and privacy settings ----
  "/account",
  "/accounts",
  "/settings/security",
  "/settings/credentials",
  "/settings/privacy",
  "/settings/password",
  "/settings/billing",
  "/settings/payment",
]);

/**
 * True when `path` contains a sensitive token as a **whole `/`-delimited segment**, or
 * as a segment's file-name stem (the token followed by `.`). `path` must already be
 * decoded, lowercased and collapsed (normalise.ts does all three).
 *
 * Review M3 fixed the start-only anchor; **D-033** narrowed the cure. Treating `-` and
 * `_` as terminators too excluded ordinary pages with their hosts —
 * `/courses/accounting/cart-theory`, `/blog/how-to-login-safely`, `/shopping-cart`,
 * `/wiki/Bank_account`, `/verify-email` — and a false exclusion is safe for privacy but
 * not for the product: this is the feature that tells someone where their attention
 * went. Only `/` and `.` end a segment now. The accepted cost is `/login-step2`, which
 * is no longer excluded: missing one login page costs less than erasing study time.
 */
export function isSensitivePath(path: string, prefixes: readonly string[] = SENSITIVE_PATH_PREFIXES): boolean {
  if (path === "") return false;
  const segments = path.split("/").filter((x) => x !== "");
  if (segments.length === 0) return false;
  for (const prefix of prefixes) {
    const parts = prefix.split("/").filter((x) => x !== "");
    const last = parts.length - 1;
    if (last < 0) continue;
    for (let i = 0; i + parts.length <= segments.length; i++) {
      let hit = true;
      for (let j = 0; j < parts.length && hit; j++) {
        const segment = segments[i + j] ?? "";
        const part = parts[j] ?? "";
        // Every part but the last must be the whole segment; the last may also be the
        // segment's stem, so `/login.php` and `/login.aspx` match and `/loginhelp` and
        // `/shopping-cart` do not.
        hit = j < last ? segment === part : segment === part || segment.startsWith(`${part}.`);
      }
      if (hit) return true;
    }
  }
  return false;
}
