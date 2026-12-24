// OBSERVATION_SPEC §3.1 step 4 and §3.2: exclusion on the raw URL and title.
// FR-M6, AC-09, SECURITY T2/T3: hosts, paths, terms, user exclusions, and the
// normalisation variants (subdomain, IDN xn--, IPv4, IPv6, ccTLD).
import { describe, expect, it } from "vitest";
import { collapsePath, exclusionReason, fragmentParts, normalise } from "../../../src/core/observation";
import { isSensitivePath, SENSITIVE_PATH_PREFIXES } from "../../../src/core/exclusions/paths";
import { hasSensitiveTerm, isSearchPage, SENSITIVE_TERMS } from "../../../src/core/exclusions/terms";
import { SENSITIVE_HOSTS } from "../../../src/core/exclusions/sensitive";

function reasonFor(url: string, title = "A page", userExclusions: readonly string[] = []) {
  const n = normalise(url);
  if (!n.ok) return `drop:${n.why}`;
  return exclusionReason(n.value, title, userExclusions);
}

describe("exclusion by host (the Day 08 list is the single source)", () => {
  it("excludes every bundled sensitive host", () => {
    for (const host of SENSITIVE_HOSTS) expect(reasonFor(`https://${host}/`)).toBe("host");
  });

  it("excludes subdomains of a sensitive host", () => {
    expect(reasonFor("https://secure.chase.com/")).toBe("host");
    expect(reasonFor("https://m.paypal.com/x")).toBe("host");
    expect(reasonFor("https://www.whatsapp.com/")).toBe("host");
  });

  it("does not exclude a host that merely ends with the same letters", () => {
    expect(reasonFor("https://notchase.com/")).toBeNull();
    expect(reasonFor("https://chase.com.evil.example/")).toBeNull();
  });

  it("excludes a ccTLD sensitive host and its subdomains", () => {
    expect(reasonFor("https://www.barclays.co.uk/login")).toBe("host");
    expect(reasonFor("https://online.barclays.co.uk/")).toBe("host");
  });
});

describe("exclusion by user host (same subdomain rule)", () => {
  it("matches the host and its subdomains, normalising the stored value", () => {
    expect(reasonFor("https://mysite.example/x", "A page", ["mysite.example"])).toBe("user_host");
    expect(reasonFor("https://a.mysite.example/x", "A page", ["WWW.MySite.Example"])).toBe("user_host");
    expect(reasonFor("https://other.example/x", "A page", ["mysite.example"])).toBeNull();
  });

  it("ignores empty entries instead of excluding everything", () => {
    expect(reasonFor("https://a.example/x", "A page", ["", "www."])).toBeNull();
  });

  it("works for an IPv4 host", () => {
    expect(reasonFor("http://192.168.1.10/app", "App", ["192.168.1.10"])).toBe("user_host");
  });
});

describe("exclusion by path (§3.2 paths.ts)", () => {
  it("every prefix matches at a segment boundary, on any host", () => {
    for (const prefix of SENSITIVE_PATH_PREFIXES) {
      expect(reasonFor(`https://shop.example${prefix}`)).toBe("path");
      expect(reasonFor(`https://shop.example${prefix}/step2`)).toBe("path");
    }
  });

  it("does not match inside a longer segment", () => {
    expect(isSensitivePath("/loginhelp")).toBe(false);
    expect(isSensitivePath("/accounts-payable")).toBe(false);
    expect(reasonFor("https://shop.example/loginhelp")).toBeNull();
    expect(isSensitivePath("")).toBe(false);
    expect(isSensitivePath("/")).toBe(false);
  });

  it("matches a percent-encoded and upper-case path, because the path is decoded first", () => {
    expect(reasonFor("https://shop.example/CHECKOUT/Step1")).toBe("path");
    expect(reasonFor("https://shop.example/%63heckout")).toBe("path");
  });

  // Review M3 fixed the start-only anchor; D-033 narrowed the cure to `/` and `.` only.
  it("matches a sensitive token as a whole segment, or as a segment stem (D-033)", () => {
    expect(reasonFor("https://shop.example/login.php")).toBe("path");
    expect(reasonFor("https://shop.example/login.aspx")).toBe("path");
    expect(reasonFor("https://shop.example/en/login")).toBe("path");
    expect(reasonFor("https://shop.example/en/login.php")).toBe("path");
    expect(reasonFor("https://shop.example/us/en/signin")).toBe("path");
    expect(reasonFor("https://shop.example/en-gb/checkout")).toBe("path");
    expect(reasonFor("https://shop.example/help/login")).toBe("path");
    expect(isSensitivePath("/users/me/password")).toBe(true);
    expect(isSensitivePath("/settings/2fa")).toBe(true);
    expect(isSensitivePath("/de_DE/account".toLowerCase())).toBe(true);
    expect(isSensitivePath("/wp-login.php")).toBe(true); // its own entry, via the stem rule
    expect(isSensitivePath("login")).toBe(true); // a path without its leading slash
  });

  // D-033: `-` and `_` are NOT segment terminators. Treating them as such excluded
  // ordinary pages together with their hosts, and a false exclusion is safe for privacy
  // but not for the product — this is the feature that says where attention went.
  it("records ordinary pages whose words merely contain a sensitive token (D-033)", () => {
    for (const path of [
      "/courses/accounting/cart-theory",
      "/blog/how-to-login-safely",
      "/shopping-cart",
      "/passwords-explained",
      "/wiki/bank_account",
      "/no-account-needed",
      "/verify-email",
      "/loginhelp",
      "/help/loginhelp",
      "/myaccounts",
      "/paygrade",
      "/accounts-payable",
    ]) {
      expect(isSensitivePath(path), path).toBe(false);
      expect(reasonFor(`https://study.example${path}`), path).toBeNull();
    }
    // The accepted cost of the narrower rule: one login page is no longer excluded.
    expect(isSensitivePath("/login-step2")).toBe(false);
    // `/payment-methods` IS still excluded — not by a terminator, but because the exact
    // path is its own entry in the list (fault 4): every large shop serves a payment
    // settings page there. See the report for this one divergence from D-033's list.
    expect(isSensitivePath("/payment-methods")).toBe(true);
  });

  it("matches on an internal page too (no host, still a sensitive path)", () => {
    expect(reasonFor("file:///billing/invoice.pdf")).toBe("path");
  });
});

describe("exclusion by sensitive term (§3.2 terms.ts)", () => {
  it("matches whole words in a query string on any host", () => {
    expect(reasonFor("https://any.example/x?q=early+symptoms+of+flu")).toBe("query_term");
    expect(reasonFor("https://any.example/x?note=bankruptcy")).toBe("query_term");
  });

  it("matches a multi-word term", () => {
    expect(hasSensitiveTerm("looking into mental health support")).toBe(true);
    expect(hasSensitiveTerm("mentalhealth")).toBe(false);
  });

  it("matches a term in the title only on a search or results page", () => {
    expect(reasonFor("https://www.google.com/search?x=1", "divorce lawyer - Google Search")).toBe("title_term");
    expect(reasonFor("https://news.example/article", "A divorce in the family")).toBeNull();
    expect(reasonFor("https://shop.example/search", "resume templates")).toBe("title_term");
  });

  it("recognises a search page by known host (with subdomains) or by path", () => {
    expect(isSearchPage("duckduckgo.com", "/")).toBe(true);
    expect(isSearchPage("search.brave.com", "/")).toBe(true);
    expect(isSearchPage("news.example", "/results/2")).toBe(true);
    expect(isSearchPage("news.example", "/article")).toBe(false);
    expect(isSearchPage(undefined, "/search")).toBe(true);
  });

  // The term list's own test (§3.2): a term with no sensitive meaning at all is a
  // fault, not caution. These three fired on ordinary study and engineering work.
  it("three over-wide terms are qualified, not bare (D-032 term list)", () => {
    expect(SENSITIVE_TERMS).not.toContain("transition");
    expect(SENSITIVE_TERMS).not.toContain("sue");
    expect(SENSITIVE_TERMS).not.toContain("bail");
    expect(SENSITIVE_TERMS).not.toContain("fired");
    expect(hasSensitiveTerm("css transition timing function")).toBe(false);
    expect(hasSensitiveTerm("state machine transition table")).toBe(false);
    expect(hasSensitiveTerm("bail out of the loop early")).toBe(false);
    expect(hasSensitiveTerm("sue the dog walker")).toBe(false);
    // D-033: bare "fired" fired on ceramics and on "fired up".
    expect(hasSensitiveTerm("how clay is fired in a kiln")).toBe(false);
    expect(hasSensitiveTerm("fired up about the match")).toBe(false);
    expect(hasSensitiveTerm("i got fired yesterday")).toBe(true);
    expect(hasSensitiveTerm("wrongfully fired claim")).toBe(true);
    // ... and the sensitive readings still match.
    expect(hasSensitiveTerm("gender transition timeline")).toBe(true);
    expect(hasSensitiveTerm("can i sue for unfair dismissal")).toBe(true);
    expect(hasSensitiveTerm("bail hearing tomorrow")).toBe(true);
  });

  it("an empty text matches nothing, and no term is itself empty", () => {
    expect(hasSensitiveTerm("")).toBe(false);
    expect(hasSensitiveTerm("!!! ???")).toBe(false);
    expect(hasSensitiveTerm("anything", [""])).toBe(false);
    expect(SENSITIVE_TERMS.every((t) => t.trim().length > 1)).toBe(true);
  });
});

describe("variants that must not slip through", () => {
  it("an IDN sensitive host is compared in xn-- form", () => {
    expect(reasonFor("https://xn--80ak6aa92e.com/login")).toBe("path");
    expect(reasonFor("https://xn--80ak6aa92e.com/", "A page", ["xn--80ak6aa92e.com"])).toBe("user_host");
  });

  it("an IPv6 page is host-less, so only path and terms can exclude it", () => {
    expect(reasonFor("http://[2001:db8::1]/login")).toBe("path");
    expect(reasonFor("http://[2001:db8::1]/x")).toBeNull();
  });

  it("a normal study page is not excluded", () => {
    expect(reasonFor("https://docs.example.com/report", "Quarterly report")).toBeNull();
  });
});

// ---------------------------------------------------------------- Day 09 review faults
describe("fault 1: a hash route must not bypass exclusion", () => {
  it("excludes a hash-routed login page", () => {
    expect(reasonFor("https://bank.example/#/login")).toBe("fragment_path");
    expect(reasonFor("https://bank.example/#/account/settings")).toBe("fragment_path");
    expect(reasonFor("https://x.example/#/checkouts/abc123")).toBe("fragment_path");
  });

  it("excludes a hash-routed sensitive search, by query and by bare fragment", () => {
    expect(reasonFor("https://x.example/#/search?q=depression")).toBe("fragment_term");
    expect(reasonFor("https://x.example/#q=bankruptcy+advice")).toBe("fragment_term");
    expect(reasonFor("https://x.example/#depression-support")).toBe("fragment_term");
  });

  it("a hash route can also make the page a search page for the title check", () => {
    expect(reasonFor("https://x.example/#/results", "divorce lawyer near me")).toBe("title_term");
  });

  it("an ordinary fragment is not excluded", () => {
    expect(reasonFor("https://docs.example.com/report#section-2", "Quarterly report")).toBeNull();
    expect(reasonFor("https://docs.example.com/report#/overview", "Quarterly report")).toBeNull();
  });

  it("fragmentParts splits a hash route into its own path and query", () => {
    expect(fragmentParts("/Search?Q=Hello%20World")).toEqual({ path: "/search", query: "q=hello world" });
    expect(fragmentParts("")).toEqual({ path: "", query: "" });
    expect(fragmentParts("plain")).toEqual({ path: "/plain", query: "" });
  });
});

describe("fault 2: a prefix anchor must not be dodged by slashes or dot segments", () => {
  it.each([
    "https://x.example//login",
    "https://x.example/////login",
    "https://x.example/./login",
    "https://x.example/a/../login",
    "https://x.example//checkout//step2",
    "https://x.example/%2f/login",
  ])("excludes %s", (url) => {
    expect(reasonFor(url)).toBe("path");
  });

  it("the same dodges fail inside a hash route too", () => {
    expect(reasonFor("https://x.example/#//login")).toBe("fragment_path");
    expect(reasonFor("https://x.example/#/a/../billing")).toBe("fragment_path");
  });

  it("collapsePath normalises //, /./ and /../ and keeps a real trailing slash", () => {
    expect(collapsePath("//login")).toBe("/login");
    expect(collapsePath("/./login")).toBe("/login");
    expect(collapsePath("/a/../login")).toBe("/login");
    expect(collapsePath("/a/b/")).toBe("/a/b/");
    expect(collapsePath("/")).toBe("/");
    expect(collapsePath("")).toBe("");
    expect(collapsePath("/../..")).toBe("/");
  });

  it("collapsing does not create a false match", () => {
    expect(reasonFor("https://x.example/help//loginhelp")).toBeNull();
  });
});

describe("fault 4: the plural and hyphenated payment and credential paths", () => {
  it.each([
    "/checkouts/abc123def456", // Shopify's real checkout path
    "/checkouts",
    "/carts/1",
    "/password-reset",
    "/change-password",
    "/new-password/abc",
    "/update-password",
    "/invoices/2026-01",
    "/payment-methods",
    "/payment-method/new",
    "/orders/12345",
    "/order/12345",
    "/subscriptions",
    "/transactions",
    "/statements/2026",
    "/transfers/new",
    "/pay/abc",
    "/basket",
    "/register",
    "/two-factor",
    "/otp",
    "/sso/callback",
    "/saml/acs",
    "/settings/billing",
    "/settings/password",
  ])("excludes %s on any host", (path) => {
    expect(reasonFor(`https://shop.example${path}`)).toBe("path");
  });

  it("still does not match a longer first segment", () => {
    expect(reasonFor("https://shop.example/checkoutsomething")).toBeNull();
    expect(reasonFor("https://shop.example/ordering")).toBeNull();
    expect(reasonFor("https://shop.example/registered-trademarks")).toBeNull();
  });
});
