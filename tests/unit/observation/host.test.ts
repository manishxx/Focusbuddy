// Day 09 review, fault 3: there must be exactly ONE host normaliser.
//
// There used to be two — `src/core/parser/sites.ts` and the observation pipeline — and
// they disagreed (`www.www.x.com` → `x.com` vs `www.x.com`), so a host the parser put on
// the allowlist could never match the host the pipeline observed. Both also mangled
// short hosts (`www.com` → `com`). These tests fail against either old copy.
import { describe, expect, it } from "vitest";
import { normaliseHost } from "../../../src/core/host";
import { normaliseHost as fromParser, findSites, SITES, buildLookup } from "../../../src/core/parser";
import { normaliseHost as fromObservation, normalise } from "../../../src/core/observation";
import { isValidHost } from "../../../src/core/storage/validate";

describe("one normaliser, re-exported, never re-implemented", () => {
  it("the parser and the pipeline export the very same function", () => {
    expect(fromParser).toBe(normaliseHost);
    expect(fromObservation).toBe(normaliseHost);
  });
});

describe("normaliseHost", () => {
  it("trims, lowercases and drops every trailing dot", () => {
    expect(normaliseHost(" WWW.Example.COM. ")).toBe("example.com");
    expect(normaliseHost("A.CO.UK...")).toBe("a.co.uk");
  });

  it("strips a leading www. repeatedly", () => {
    expect(normaliseHost("www.www.x.com")).toBe("x.com");
    expect(normaliseHost("www.www.www.x.com")).toBe("x.com");
    expect(normaliseHost("www.x.com")).toBe("x.com");
  });

  it("stops while the remainder still has two labels, so short hosts are not mangled", () => {
    // `www.com` is a real registrable domain; `com` is not a host at all.
    expect(normaliseHost("www.com")).toBe("www.com");
    expect(normaliseHost("www.www.com")).toBe("www.com");
    expect(normaliseHost("www.")).toBe("www");
    expect(normaliseHost("www")).toBe("www");
  });

  it("never turns a valid host into an invalid one", () => {
    for (const raw of ["www.com", "www.", "www.www.x.com", "WWW.Example.COM.", "a.b.c.d.e.com"]) {
      const out = normaliseHost(raw);
      if (isValidHost(raw.toLowerCase().trim().replace(/\.+$/, ""))) expect(isValidHost(out), raw).toBe(true);
    }
  });

  it("leaves a subdomain that merely contains www alone", () => {
    expect(normaliseHost("sub.www.example.com")).toBe("sub.www.example.com");
    expect(normaliseHost("wwwx.example.com")).toBe("wwwx.example.com");
  });

  it("keeps an IDN in its xn-- form and an IPv4 literal as-is", () => {
    expect(normaliseHost("WWW.XN--80AK6AA92E.com")).toBe("xn--80ak6aa92e.com");
    expect(normaliseHost("192.168.1.10")).toBe("192.168.1.10");
  });
});

describe("the parser's allowlist and the pipeline's host agree (the point of fault 3)", () => {
  it.each([
    ["www.www.example.com", "https://www.www.example.com/x"],
    ["www.com", "https://www.com/x"],
    ["example.co.uk", "https://WWW.Example.CO.UK./news"],
    ["xn--80ak6aa92e.com", "https://www.xn--80ak6aa92e.com/"],
  ])("%s", (spoken, url) => {
    const fromText = normaliseHost(spoken);
    const r = normalise(url);
    expect(r.ok && r.value.host).toBe(fromText);
  });

  it("a host the parser extracts from a sentence matches what the pipeline observes", () => {
    const lookup = buildLookup(SITES);
    const found = findSites("i'll be on www.www.github.com and stackoverflow.com", lookup, []);
    expect(found.hosts.length).toBeGreaterThan(0);
    for (const host of found.hosts) {
      const observed = normalise(`https://www.${host}/some/path`);
      expect(observed.ok && observed.value.host, host).toBe(host);
    }
  });
});
