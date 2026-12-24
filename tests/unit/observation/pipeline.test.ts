// OBSERVATION_SPEC §3: the whole pure pipeline, step by step, plus the privacy
// guarantees that are structural rather than advisory (principle 1, D-028).
import { describe, expect, it } from "vitest";
import { dedupKey, observe } from "../../../src/core/observation";
import { flagsOf, obsCtx, obsOf, OWN_ORIGIN, raw, run, T0 } from "./helpers";

describe("drops (nothing is recorded at all)", () => {
  it("no URL", () => {
    expect(run({ url: "" })).toEqual({ kind: "drop", why: "no_url" });
    expect(run({ url: "   " })).toEqual({ kind: "drop", why: "no_url" });
  });

  it("an unsupported scheme", () => {
    expect(run({ url: "data:text/html,<b>x" })).toEqual({ kind: "drop", why: "unsupported_scheme" });
  });

  it("a malformed URL", () => {
    expect(run({ url: "https://" })).toEqual({ kind: "drop", why: "malformed_url" });
  });

  it("never throws, whatever it is handed", () => {
    for (const url of ["", "%%%", "https://a.com/%", "chrome://", "about:", "https://[::1"]) {
      expect(() => observe(raw({ url }), obsCtx())).not.toThrow();
    }
  });
});

describe("step 2: incognito (FR-M5, AC-21)", () => {
  it("off by default: a private tab produces no event at all", () => {
    expect(run({ incognito: true })).toEqual({ kind: "drop", why: "incognito_off" });
  });

  it("on: the observation is ephemeral, with no host and no volatile", () => {
    const obs = obsOf({ incognito: true }, { incognitoMonitoring: true });
    expect(obs.flags.ephemeral).toBe(true);
    expect(obs.host).toBeUndefined();
    expect(obs.volatile).toBeUndefined();
  });

  it("the drop happens before normalisation, so even a malformed private URL is just dropped", () => {
    expect(run({ incognito: true, url: "https://" })).toEqual({ kind: "drop", why: "incognito_off" });
  });
});

describe("step 4: exclusion drops the host and the volatile data (AC-09)", () => {
  it("a sensitive host keeps neither host nor title", () => {
    const obs = obsOf({ url: "https://mail.google.com/mail/u/0", title: "Inbox (3) - me@example.com - Gmail" });
    expect(obs.flags.excluded).toBe(true);
    expect(obs.host).toBeUndefined();
    expect(obs.volatile).toBeUndefined();
    expect(JSON.stringify(obs)).not.toContain("gmail");
    expect(JSON.stringify(obs)).not.toContain("Inbox");
  });

  it("a sensitive search keeps nothing either", () => {
    const obs = obsOf({ url: "https://www.google.com/search?q=divorce+lawyer", title: "divorce lawyer - Google" });
    expect(obs.flags.excluded).toBe(true);
    expect(obs.host).toBeUndefined();
    expect(obs.volatile).toBeUndefined();
  });

  it("a user exclusion behaves the same way", () => {
    const obs = obsOf({ url: "https://private.example/x" }, { userExclusions: ["private.example"] });
    expect(obs.flags.excluded).toBe(true);
    expect(obs.host).toBeUndefined();
  });
});

describe("step 5: internal pages (neutral)", () => {
  it("our own extension pages are internal, never drift", () => {
    const obs = obsOf({ url: `${OWN_ORIGIN}/intervention.html#relevant`, title: "Back to your session?" });
    expect(obs.flags.internal).toBe(true);
    expect(obs.host).toBeUndefined();
  });

  it("another extension, chrome:, about:, file: and an IPv6 page are internal", () => {
    for (const url of [
      "chrome-extension://otherextensionidotherextensio/p.html",
      "chrome://settings/",
      "chrome://newtab/",
      "about:blank",
      "file:///tmp/notes.txt",
      "http://[2001:db8::1]/x",
    ]) {
      const obs = obsOf({ url });
      expect(obs.flags.internal, url).toBe(true);
      expect(obs.host, url).toBeUndefined();
    }
  });

  it("an own-origin look-alike is not treated as our page", () => {
    const obs = obsOf({ url: `${OWN_ORIGIN}evil/p.html` });
    // Still a chrome-extension: URL, so internal either way — but not via isOwnPage.
    expect(obs.flags.internal).toBe(true);
    expect(observe(raw({ url: "https://a.com/x" }), obsCtx({ ownExtensionOrigin: "" })).kind).toBe("observation");
  });
});

describe("step 6: placeholder does not drop the host", () => {
  it("a placeholder on an allowed host still accounts time", () => {
    const obs = obsOf({ url: "https://youtube.com/watch?v=abc", title: "YouTube" });
    expect(obs.flags.placeholder).toBe(true);
    expect(obs.host).toBe("youtube.com");
  });
});

describe("step 7: what may be stored", () => {
  it("an ordinary page keeps host, flags, time and an in-memory volatile", () => {
    const obs = obsOf();
    expect(obs).toMatchObject({
      tabId: 7,
      host: "docs.example.com",
      at: T0,
      flags: { excluded: false, internal: false, placeholder: false, ephemeral: false },
    });
    expect(obs.volatile).toEqual({ title: "Quarterly report", pathHint: "/report" });
  });

  it("the storable part has exactly the documented keys and no title-derived value", () => {
    const obs = obsOf();
    const storable: Record<string, unknown> = { ...obs };
    delete storable.volatile;
    expect(Object.keys(storable).sort()).toEqual(["at", "flags", "host", "tabId"]);
    expect(JSON.stringify(storable)).not.toContain("Quarterly");
    expect(JSON.stringify(storable)).not.toContain("report"); // not even the path
  });

  it("volatile is attached only when nothing hostless is set", () => {
    expect(flagsOf().placeholder).toBe(false);
    expect(obsOf({ url: "chrome://settings/" }).volatile).toBeUndefined();
    expect(obsOf({ url: "https://paypal.com/" }).volatile).toBeUndefined();
    expect(obsOf({ incognito: true }, { incognitoMonitoring: true }).volatile).toBeUndefined();
  });
});

describe("step 8: the dedup key", () => {
  it("is stable for the same context and differs on any change", () => {
    const a = dedupKey(obsOf());
    expect(dedupKey(obsOf())).toBe(a);
    expect(dedupKey(obsOf({ title: "Quarterly report (2)" }))).not.toBe(a);
    expect(dedupKey(obsOf({ url: "https://docs.example.com/other" }))).not.toBe(a);
    expect(dedupKey(obsOf({ tabId: 8 }))).not.toBe(a);
  });

  it("ignores the timestamp, so a repeat of the same context is one observation", () => {
    expect(dedupKey(obsOf({ at: T0 + 5_000 }))).toBe(dedupKey(obsOf()));
  });

  it("contains the title — which is exactly why it never leaves the shell's memory", () => {
    expect(dedupKey(obsOf())).toContain("Quarterly report");
  });
});

describe("AC-18: floods and placeholder-then-real titles", () => {
  it("50 identical title updates produce one distinct key", () => {
    const keys = new Set<string>();
    for (let i = 0; i < 50; i++) keys.add(dedupKey(obsOf({ at: T0 + i * 10 })));
    expect(keys.size).toBe(1);
  });

  it("a YouTube SPA navigation: bare title then the real title are two observations", () => {
    const bare = obsOf({ url: "https://www.youtube.com/watch?v=abc", title: "YouTube" });
    const real = obsOf({ url: "https://www.youtube.com/watch?v=abc", title: "Linear algebra, lecture 3 - YouTube" });
    expect(bare.flags.placeholder).toBe(true);
    expect(real.flags.placeholder).toBe(false);
    expect(dedupKey(bare)).not.toBe(dedupKey(real));
    expect(bare.host).toBe("youtube.com");
    expect(real.host).toBe("youtube.com");
  });
});

describe("Day 09 review faults, end to end through observe()", () => {
  it("fault 1: a hash-routed login page is excluded, with no host and no volatile", () => {
    const obs = obsOf({ url: "https://bank.example/#/login", title: "My Bank" });
    expect(obs.flags.excluded).toBe(true);
    expect(obs.host).toBeUndefined();
    expect(obs.volatile).toBeUndefined();
    expect(JSON.stringify(obs)).not.toContain("bank.example");
  });

  it("fault 1: a hash-routed sensitive search is excluded", () => {
    const obs = obsOf({ url: "https://x.example/#/search?q=hiv+test", title: "Search" });
    expect(obs.flags.excluded).toBe(true);
    expect(obs.host).toBeUndefined();
  });

  it("fault 1: a fragment never reaches the storable part or the pathHint", () => {
    const obs = obsOf({ url: "https://docs.example.com/report#section-7-secret", title: "Quarterly report" });
    expect(obs.host).toBe("docs.example.com");
    expect(obs.volatile?.pathHint).toBe("/report");
    const storable: Record<string, unknown> = { ...obs };
    delete storable.volatile;
    expect(JSON.stringify(storable)).not.toContain("section-7");
  });

  it("fault 2: //login is excluded", () => {
    const obs = obsOf({ url: "https://x.example//login", title: "Sign in" });
    expect(obs.flags.excluded).toBe(true);
    expect(obs.host).toBeUndefined();
  });

  it("fault 4: Shopify's /checkouts/<id> is excluded", () => {
    const obs = obsOf({ url: "https://shop.example/checkouts/c1-abc123", title: "Checkout" });
    expect(obs.flags.excluded).toBe(true);
    expect(obs.host).toBeUndefined();
  });

  it("fault 3: the host the pipeline reports is the shared normaliser's output", () => {
    expect(obsOf({ url: "https://www.www.example.com/x" }).host).toBe("example.com");
    expect(obsOf({ url: "https://www.com/x" }).host).toBe("www.com");
  });
});
