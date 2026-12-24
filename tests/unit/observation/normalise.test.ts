// OBSERVATION_SPEC §3.1 steps 1, 3 and 5: the scheme gate and host normalisation.
import { describe, expect, it } from "vitest";
import {
  ALLOWED_SCHEMES,
  authorityHost,
  decodeSafe,
  normalise,
  normaliseHost,
  parseUrl,
  PATH_HINT_MAX,
  pathHintOf,
} from "../../../src/core/observation";

const hostOf = (url: string): string | undefined => {
  const r = normalise(url);
  return r.ok ? r.value.host : undefined;
};
const why = (url: string): string => {
  const r = normalise(url);
  return r.ok ? "ok" : r.why;
};

describe("parseUrl", () => {
  it("splits scheme, authority, path and query", () => {
    expect(parseUrl("https://a.example.com:8443/x/y?q=1#frag")).toEqual({
      scheme: "https",
      authority: "a.example.com:8443",
      path: "/x/y",
      query: "q=1",
      fragment: "frag",
    });
  });

  it("handles opaque schemes and schemes with no path", () => {
    expect(parseUrl("about:blank")).toEqual({
      scheme: "about",
      authority: "",
      path: "blank",
      query: "",
      fragment: "",
    });
    expect(parseUrl("https://a.com")).toEqual({
      scheme: "https",
      authority: "a.com",
      path: "",
      query: "",
      fragment: "",
    });
    expect(parseUrl("file:///Users/me/notes.txt")?.path).toBe("/Users/me/notes.txt");
  });

  it("rejects what is not a URL", () => {
    for (const bad of ["", "   ", "not a url", "//a.com/x", "/just/a/path", `https://a.com/${"x".repeat(9_000)}`]) {
      expect(parseUrl(bad)).toBeNull();
    }
  });

  it("rejects an authority with characters that cannot be in one", () => {
    expect(parseUrl("https://a .com/x")).toBeNull();
    expect(parseUrl("https://a\\b.com/x")).toBeNull();
  });
});

describe("the scheme gate (step 1)", () => {
  it("keeps exactly the six allowed schemes", () => {
    expect([...ALLOWED_SCHEMES].sort()).toEqual(["about", "chrome", "chrome-extension", "file", "http", "https"]);
    expect(why("http://a.com/")).toBe("ok");
    expect(why("https://a.com/")).toBe("ok");
    expect(why("chrome://settings/")).toBe("ok");
    expect(why("chrome-extension://abc/page.html")).toBe("ok");
    expect(why("about:blank")).toBe("ok");
    expect(why("file:///tmp/x.txt")).toBe("ok");
  });

  it("drops every other scheme", () => {
    for (const url of [
      "data:text/html,<b>x",
      "blob:https://a.com/1234",
      "view-source:https://a.com/",
      "ftp://a.com/x",
      "javascript:alert(1)",
      "devtools://devtools/bundled/x.html",
      "mailto:a@b.com",
      "fb-custom://x",
    ]) {
      expect(why(url)).toBe("unsupported_scheme");
    }
  });

  it("an unparsable URL is malformed_url, never a silent pass", () => {
    expect(why("not a url")).toBe("malformed_url");
    expect(why("https://")).toBe("malformed_url");
    expect(why("https://:8080/x")).toBe("malformed_url");
  });
});

describe("host normalisation (step 3)", () => {
  it("lowercases, drops a trailing dot and a leading www.", () => {
    expect(hostOf("https://WWW.Example.COM./x")).toBe("example.com");
    expect(normaliseHost("WWW.A.CO.UK.")).toBe("a.co.uk");
    expect(hostOf("https://sub.www.example.com/")).toBe("sub.www.example.com");
  });

  it("keeps IDNs in their xn-- ASCII form (no punycode library, PARSER_SPEC §5)", () => {
    expect(hostOf("https://xn--bcher-kva.example/x")).toBe("xn--bcher-kva.example");
    expect(hostOf("https://www.xn--80ak6aa92e.com/")).toBe("xn--80ak6aa92e.com");
  });

  it("a Unicode host is never invented: it fails the host rule and is dropped", () => {
    expect(why("https://bücher.example/x")).toBe("malformed_url");
  });

  it("keeps an IPv4 literal as a host", () => {
    expect(hostOf("http://192.168.1.10:3000/app")).toBe("192.168.1.10");
    expect(hostOf("http://127.0.0.1/x")).toBe("127.0.0.1");
  });

  it("an IPv6 literal yields no host and counts as internal (DATA_MODEL §8)", () => {
    const r = normalise("http://[2001:db8::1]:8080/x");
    expect(r.ok && r.value.host).toBeUndefined();
    expect(r.ok && r.value.internal).toBe(true);
  });

  it("drops userinfo and the port", () => {
    expect(authorityHost("user:pw@a.com:443")).toBe("a.com");
    expect(authorityHost("[::1]:80")).toBeNull();
    expect(hostOf("https://user@a.com/x")).toBe("a.com");
  });

  it("a ccTLD host is an ordinary host", () => {
    expect(hostOf("https://www.bbc.co.uk/news")).toBe("bbc.co.uk");
  });

  it("every internal scheme is host-less and internal", () => {
    for (const url of ["chrome://newtab/", "about:blank", "file:///tmp/a.txt", "chrome-extension://abc/p.html"]) {
      const r = normalise(url);
      expect(r.ok && r.value.internal).toBe(true);
      expect(r.ok && r.value.host).toBeUndefined();
    }
  });
});

describe("path, query and pathHint", () => {
  it("percent-decodes and lowercases the path and query", () => {
    const r = normalise("https://a.com/A%2FB/C?Q=Hello%20World");
    expect(r.ok && r.value.path).toBe("/a/b/c");
    expect(r.ok && r.value.query).toBe("q=hello world");
  });

  it("a bad escape sequence keeps the raw text instead of throwing", () => {
    expect(decodeSafe("%E0%A4%A")).toBe("%E0%A4%A");
    expect(why("https://a.com/%E0%A4%A")).toBe("ok");
  });

  it("pathHint is truncated and absent for a root path", () => {
    const r = normalise(`https://a.com/${"x".repeat(200)}`);
    expect(r.ok ? (pathHintOf(r.value)?.length ?? 0) : 0).toBe(PATH_HINT_MAX);
    const root = normalise("https://a.com/");
    expect(root.ok && pathHintOf(root.value)).toBeUndefined();
  });
});
