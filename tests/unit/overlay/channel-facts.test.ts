/**
 * `createChannelFacts` — ADR-0009's channel facts, extracted from `sw.ts` by D17-B5.
 *
 * **Why this file exists.** These rules decided three of this project's bugs — B-015 (the
 * sound's absence made `overlay_disabled` unreachable), B-022 (an absent channel reported as
 * a given-up rung) and B-024 (a stale observation deciding a later session's ladder) — and
 * not one of them could be tested, because they lived in `sw.ts`, which registers `chrome.*`
 * listeners on import and cannot be loaded under vitest at all (B-019). B-024 in particular
 * was fixed on Day 16 **without a test**, and is the one bug on the tracker that never met
 * D-084's bar. It meets it below.
 *
 * There is no `chrome` global in this file and nothing installs one. That is the point of
 * the extraction: if any of this needed `chrome`, it would still be untestable.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createChannelFacts, type ChannelFacts } from "../../../src/shell/adapters/channelFacts";
import type { Observation } from "../../../src/core/observation/types";
import { defaultPreferences } from "../../../src/core/storage/defaults";
import type { Preferences } from "../../../src/core/types";

const obs = (host: string, over: Partial<Observation["flags"]> = {}): Observation => ({
  tabId: 7,
  host,
  flags: { excluded: false, internal: false, placeholder: false, ephemeral: false, ...over },
  at: 1_700_000_000_000,
});

type RigOptions = {
  overlay?: boolean;
  sound?: boolean;
  offscreen?: boolean;
  hardened?: boolean;
  /** Hosts the browser says are granted. Everything else is a no. */
  granted?: readonly string[];
  prefsFails?: boolean;
};

function rig(options: RigOptions = {}): {
  facts: ChannelFacts;
  origins: string[];
  settle: () => Promise<void>;
} {
  const base = defaultPreferences();
  const prefs: Preferences = {
    ...base,
    overlay: { ...base.overlay, enabled: options.overlay ?? true },
    sound: { ...base.sound, enabled: options.sound ?? true },
  };
  const origins: string[] = [];
  const facts = createChannelFacts({
    prefs: () =>
      options.prefsFails === true ? Promise.reject(new Error("storage_unavailable")) : Promise.resolve(prefs),
    hasOrigin: (pattern) => {
      origins.push(pattern);
      return Promise.resolve((options.granted ?? []).some((h) => pattern.includes(`//${h}/`)));
    },
    offscreenSupported: options.offscreen ?? true,
    hardened: options.hardened === false ? Promise.reject(new Error("no")) : Promise.resolve(true),
  });
  // `hardened` is a promise the module subscribes to; and `observed` fires the grant lookup
  // without awaiting it. Flushing the microtask queue is how a test sees the settled state.
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  };
  return { facts, origins, settle };
}

const sorted = (set: ReadonlySet<string>): string[] => [...set].sort();

describe("createChannelFacts — the deliverable set (ADR-0009)", () => {
  it("before any read, the cache holds the shipped defaults and nothing more", () => {
    const { facts } = rig();
    const d = defaultPreferences();
    // No refresh and no observation. The preference-backed facts start at the defaults
    // rather than at "off", which is deliberate and is safe in exactly one direction: the
    // sound's default is on and its other fact (the offscreen API) is a real answer already,
    // so an optimistic sound here is the same answer a refresh would give. The overlay's
    // default is off, and even were it on it needs a page, so it cannot be optimistic.
    expect(d.sound.enabled, "if this default ever flips, the sentence above needs rereading").toBe(true);
    expect(sorted(facts.deliverableChannels())).toEqual(["badge", "notification", "panel", "sound"]);
    expect(sorted(facts.deliverableChannels()), "no page has been seen").not.toContain("overlay");
  });

  it("sound needs the preference AND the offscreen API, and needs no page (AUDIO_SPEC §4)", async () => {
    const on = rig({ sound: true, overlay: false });
    await on.facts.refresh();
    expect(
      sorted(on.facts.deliverableChannels()),
      "no observation has ever arrived, and the sound is deliverable anyway",
    ).toContain("sound");
    expect(on.origins, "and no permission was consulted for it").toEqual([]);

    const off = rig({ sound: false, overlay: false });
    await off.facts.refresh();
    expect(sorted(off.facts.deliverableChannels())).not.toContain("sound");

    const old = rig({ sound: true, overlay: false, offscreen: false });
    await old.facts.refresh();
    expect(sorted(old.facts.deliverableChannels()), "a browser with no offscreen API").not.toContain("sound");
  });

  it("overlay needs all four of OVERLAY_SPEC §2's conditions", async () => {
    const r = rig({ granted: ["example.com"] });
    await r.facts.refresh();
    r.facts.observed(obs("example.com"));
    await r.settle();
    expect(sorted(r.facts.deliverableChannels())).toContain("overlay");

    // Each condition, removed one at a time. The preference:
    const noPref = rig({ overlay: false, granted: ["example.com"] });
    await noPref.facts.refresh();
    noPref.facts.observed(obs("example.com"));
    await noPref.settle();
    expect(sorted(noPref.facts.deliverableChannels())).not.toContain("overlay");

    // The host grant — and a host with no answer yet is a **no**:
    const noGrant = rig({ granted: [] });
    await noGrant.facts.refresh();
    noGrant.facts.observed(obs("example.com"));
    await noGrant.settle();
    expect(sorted(noGrant.facts.deliverableChannels())).not.toContain("overlay");

    // Hardening:
    const soft = rig({ granted: ["example.com"], hardened: false });
    await soft.facts.refresh();
    soft.facts.observed(obs("example.com"));
    await soft.settle();
    expect(sorted(soft.facts.deliverableChannels())).not.toContain("overlay");

    // And the page itself. An incognito tab is a target the overlay must not reach.
    const priv = rig({ granted: ["example.com"] });
    await priv.facts.refresh();
    priv.facts.observed(obs("example.com", { ephemeral: true }));
    await priv.settle();
    expect(sorted(priv.facts.deliverableChannels())).not.toContain("overlay");
  });

  it("the grant is per host, and a new host gets a fresh answer", async () => {
    const r = rig({ granted: ["allowed.example"] });
    await r.facts.refresh();
    r.facts.observed(obs("allowed.example"));
    await r.settle();
    expect(r.facts.hostAllowed()).toBe(true);
    expect(sorted(r.facts.deliverableChannels())).toContain("overlay");

    // Chrome's own site-access UI can narrow a wildcard to particular sites, so moving to a
    // site outside the grant must lose the overlay rather than keep the previous answer.
    r.facts.observed(obs("other.example"));
    await r.settle();
    expect(r.facts.hostAllowed()).toBe(false);
    expect(sorted(r.facts.deliverableChannels())).not.toContain("overlay");

    // Back again: asked again, not remembered.
    r.facts.observed(obs("allowed.example"));
    await r.settle();
    expect(r.facts.hostAllowed()).toBe(true);
  });

  it("asks https first and stops there, and asks nothing at all for no host", async () => {
    const r = rig({ granted: ["allowed.example"] });
    r.facts.observed(obs("allowed.example"));
    await r.settle();
    expect(r.origins).toEqual(["https://allowed.example/*"]);

    // An excluded or internal page yields no host, and there is nothing to ask about.
    const none = rig();
    const hostless: Observation = { tabId: 7, flags: { ...obs("x").flags, internal: true }, at: 1 };
    none.facts.observed(hostless);
    await none.settle();
    expect(none.origins).toEqual([]);
    expect(none.facts.hostAllowed()).toBe(false);
  });

  it("a preference read that fails falls back to the defaults rather than throwing", async () => {
    const r = rig({ prefsFails: true });
    await expect(r.facts.refresh()).resolves.toBeUndefined();
    const d = defaultPreferences();
    expect(
      sorted(r.facts.deliverableChannels()).includes("sound"),
      "whatever the default preference says, and not a crash",
    ).toBe(d.sound.enabled);
  });
});

describe("createChannelFacts — undetermined is narrower than absent (D-105, B-022)", () => {
  it("the overlay is undetermined only with the preference on and no observation", async () => {
    const r = rig({ overlay: true });
    await r.facts.refresh();
    expect(sorted(r.facts.undeterminedChannels()), "nobody has been able to ask yet").toEqual(["overlay"]);

    r.facts.observed(obs("example.com"));
    await r.settle();
    expect(sorted(r.facts.undeterminedChannels()), "asked, and answered no").toEqual([]);
  });

  it("the preference being off is a real no, not an unknown", async () => {
    const r = rig({ overlay: false });
    await r.facts.refresh();
    expect(sorted(r.facts.undeterminedChannels())).toEqual([]);
    expect(sorted(r.facts.deliverableChannels())).not.toContain("overlay");
  });

  it("**sound is never undetermined**, on any combination of its facts (AUDIO_SPEC §4)", async () => {
    // The rule that D17-B4 was told not to touch, pinned so a later change has to mean it.
    // Both of the sound's facts are answerable without a page, so an absent sound is always
    // a real no — which is what lets the session-start gate speak about it before the first
    // check-in, and is the whole of D-121's asymmetry.
    for (const sound of [true, false])
      for (const offscreen of [true, false])
        for (const observation of [true, false]) {
          const r = rig({ sound, offscreen, overlay: false });
          await r.facts.refresh();
          if (observation) {
            r.facts.observed(obs("example.com"));
            await r.settle();
          }
          expect(sorted(r.facts.undeterminedChannels()), `sound=${sound} offscreen=${offscreen}`).toEqual([]);
        }
  });

  it("hardening and the host grant are NOT undetermined, deliberately", async () => {
    // `hardened` false may also mean "not resolved yet", and a narrow rule that is exactly
    // true beats a wider one that guesses. So a shell that has not finished hardening, on a
    // page it has seen, reports the overlay as a plain no.
    const r = rig({ hardened: false, granted: ["example.com"] });
    await r.facts.refresh();
    r.facts.observed(obs("example.com"));
    await r.settle();
    expect(sorted(r.facts.deliverableChannels())).not.toContain("overlay");
    expect(sorted(r.facts.undeterminedChannels())).toEqual([]);
  });
});

describe("B-024 / D-110 — a session never inherits the page the last one was looking at", () => {
  /**
   * **The test this bug never had.** `lastObservation` had exactly one writer and no reader
   * ever cleared it. The premise `undeterminedChannels()` rests on — "at `session.start`
   * there is no observation and there cannot be one" — was therefore true of the *first*
   * session of a service-worker lifetime and false of every session after it in the same
   * worker. The second session computed the overlay's availability from the first session's
   * page, and that decided whether its user was warned about their ladder at all.
   *
   * A service-worker lifetime is one `createChannelFacts` instance, so "the same worker,
   * a second session" is exactly one instance used twice — which is what these tests do.
   */
  let r: ReturnType<typeof rig>;

  beforeEach(async () => {
    r = rig({ overlay: true, granted: ["allowed.example"] });
    await r.facts.refresh();
  });

  it("the stale YES: an overlay that was deliverable on the last session's page is not inherited", async () => {
    // Session 1 ran on a granted page and could deliver the overlay.
    r.facts.observed(obs("allowed.example"));
    await r.settle();
    expect(sorted(r.facts.deliverableChannels()), "session 1, mid-flight").toContain("overlay");
    expect(sorted(r.facts.undeterminedChannels())).toEqual([]);

    // Session 1 ends. Session 2 starts in the same worker, before any observation.
    r.facts.sessionEnded();
    expect(
      sorted(r.facts.deliverableChannels()),
      "session 2 has seen no page, so it can deliver no overlay",
    ).not.toContain("overlay");
    expect(
      sorted(r.facts.undeterminedChannels()),
      "and the overlay is UNDETERMINED, which is what keeps the notice from lying either way",
    ).toEqual(["overlay"]);
  });

  it("the stale NO: a gap is not recorded on the previous session's evidence", async () => {
    // Session 1 ran on a page outside the grant: a real, answered no.
    r.facts.observed(obs("denied.example"));
    await r.settle();
    expect(sorted(r.facts.deliverableChannels())).not.toContain("overlay");
    expect(sorted(r.facts.undeterminedChannels()), "session 1 asked and got a no").toEqual([]);

    // Session 2 must not carry that no forward as though it had asked.
    r.facts.sessionEnded();
    expect(
      sorted(r.facts.undeterminedChannels()),
      "session 2 has asked nobody, and an unasked channel is not a rung the user gave up",
    ).toEqual(["overlay"]);
  });

  it("a PAUSE keeps the page, because a paused session resumes on it", async () => {
    // The other half of the fix, and the reason it is not simply "clear it whenever the
    // session is not ACTIVE": `onState` calls `sessionEnded` only when the session is gone,
    // never on a pause. Forgetting on a pause would throw away a fact that is still true and
    // would report a determined channel as undetermined for as long as the mute lasted.
    r.facts.observed(obs("allowed.example"));
    await r.settle();
    expect(sorted(r.facts.deliverableChannels())).toContain("overlay");
    // No `sessionEnded` — this is what a pause looks like from here: nothing happens.
    expect(sorted(r.facts.deliverableChannels()), "still the same page").toContain("overlay");
    expect(sorted(r.facts.undeterminedChannels())).toEqual([]);
  });

  it("the grant outlives the session but cannot be read without a page", async () => {
    // `sessionEnded` forgets the observation and not the grant — the grant is a fact about
    // the browser's permissions, which the end of a session does not change. It is
    // unreachable regardless, because every read of it is guarded by `obs !== null`.
    r.facts.observed(obs("allowed.example"));
    await r.settle();
    r.facts.sessionEnded();
    expect(r.facts.hostAllowed(), "the permission is still held").toBe(true);
    expect(sorted(r.facts.deliverableChannels()), "and still cannot put an overlay anywhere").not.toContain("overlay");
  });

  it("refresh after the session ends asks about no host, rather than the forgotten one", async () => {
    r.facts.observed(obs("allowed.example"));
    await r.settle();
    r.facts.sessionEnded();
    const before = r.origins.length;
    await r.facts.refresh();
    expect(r.origins.length, "no host to ask about, so nothing is asked").toBe(before);
    expect(r.facts.hostAllowed(), "and the grant is dropped rather than left to look current").toBe(false);
  });
});

describe("the preference-removal path `sw.ts` drives (OVERLAY_SPEC §3)", () => {
  it("exposes exactly the two facts that handler needs, and no writer", async () => {
    const r = rig({ overlay: true, granted: [] });
    await r.facts.refresh();
    r.facts.observed(obs("denied.example"));
    await r.settle();
    // `permissions.onRemoved` turns the preference off when it is on and the grant is gone.
    // The write itself stays in `sw.ts`, which owns the engine; this module only answers.
    expect(r.facts.overlayPrefs().enabled).toBe(true);
    expect(r.facts.hostAllowed()).toBe(false);
    expect(Object.keys(r.facts)).not.toContain("setOverlayPrefs");
  });

  it("sees a preference change on the next refresh, not before it", async () => {
    const base = defaultPreferences();
    let enabled = true;
    const facts = createChannelFacts({
      prefs: () => Promise.resolve({ ...base, overlay: { ...base.overlay, enabled } }),
      hasOrigin: () => Promise.resolve(true),
      offscreenSupported: true,
      hardened: Promise.resolve(true),
    });
    await facts.refresh();
    expect(facts.overlayPrefs().enabled).toBe(true);
    enabled = false;
    expect(facts.overlayPrefs().enabled, "a cache, and honest about it").toBe(true);
    await facts.refresh();
    expect(facts.overlayPrefs().enabled).toBe(false);
  });
});

describe("the module holds no Chrome of its own", () => {
  it("loads and works with no `chrome` global in scope", () => {
    // B-019's wall, and the reason for this extraction: `sw.ts` cannot be imported here at
    // all. If `channelFacts.ts` reached for `chrome` directly, this file could not exist.
    expect(typeof (globalThis as { chrome?: unknown }).chrome).toBe("undefined");
    expect(() => rig().facts.deliverableChannels()).not.toThrow();
  });

  it("starts no timer and reads no clock", () => {
    vi.useFakeTimers();
    try {
      const r = rig();
      r.facts.observed(obs("example.com"));
      expect(vi.getTimerCount(), "a fact cache that schedules nothing cannot go stale on its own").toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
