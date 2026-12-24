// OBSERVATION_SPEC §2.3: resolution, coalescing, the per-tab rate limit and dedup,
// plus AC-17 (only the focused window's active tab) and AC-20 (no work, no calls).
import { describe, expect, it } from "vitest";
import type { Observation } from "../../../src/core/observation";
import type { SessionInput } from "../../../src/core/session";
import { createGate, type Gate } from "../../../src/shell/observation/gate";
import { COALESCE_MS, createResolver, DEDUP_MAX, RATE_LIMIT_MS } from "../../../src/shell/observation/resolver";
import { addWindow, fakeChrome, fakeTimers, setTab, type FakeChrome } from "./fakes";
import { obsCtx, T0 } from "./helpers";

type Rig = {
  f: FakeChrome;
  gate: Gate;
  resolver: ReturnType<typeof createResolver>;
  observed: Observation[];
  diag: string[];
  timers: ReturnType<typeof fakeTimers>;
  /** Queue a resolve and drain every timer and promise it causes. */
  tick: (ms?: number) => Promise<void>;
};

function rig(
  options: {
    session?: boolean;
    incognitoMonitoring?: boolean;
    userExclusions?: string[];
    /** The engine's answer; review M2 makes an `ok: false` reply a failure. */
    reply?: (n: number) => Promise<{ ok: boolean }>;
  } = {},
): Rig {
  const f = fakeChrome();
  const timers = fakeTimers(T0);
  const observed: Observation[] = [];
  const diag: string[] = [];
  let submits = 0;
  const gate = createGate({
    readSession: () => Promise.resolve({ recording: options.session !== false, present: options.session !== false }),
  });
  const resolver = createResolver({
    gate,
    tabs: f.tabs,
    windows: f.windows,
    now: timers.now,
    schedule: timers.schedule,
    context: () =>
      Promise.resolve(
        obsCtx({
          ...(options.incognitoMonitoring !== undefined && { incognitoMonitoring: options.incognitoMonitoring }),
          ...(options.userExclusions !== undefined && { userExclusions: options.userExclusions }),
        }),
      ),
    submit: (input: SessionInput) => {
      if (input.kind === "observation") observed.push(input.obs);
      submits += 1;
      return options.reply === undefined ? Promise.resolve({ ok: true }) : options.reply(submits);
    },
    diag: (code) => diag.push(code),
  });
  const tick = async (ms = COALESCE_MS): Promise<void> => {
    // Let the gate promise settle, then fire the coalescing timer, then drain.
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
      timers.advance(i === 0 ? ms : 0);
      await resolver.settled();
    }
  };
  return { f, gate, resolver, observed, diag, timers, tick };
}

describe("AC-20: no session, no work", () => {
  it("one gate read, then zero Chrome calls and zero observations", async () => {
    const r = rig({ session: false });
    addWindow(r.f, 1);
    setTab(r.f, 1);
    for (let i = 0; i < 20; i++) r.resolver.resolve();
    await r.tick();
    expect(r.observed).toEqual([]);
    expect(r.f.calls).toEqual([]);
    expect(r.gate.reads()).toBe(1);
    expect(r.gate.state()).toBe("off");
    // Everything after the read short-circuits before any await.
    r.resolver.resolve();
    await r.tick();
    expect(r.f.calls).toEqual([]);
    expect(r.gate.reads()).toBe(1);
  });
});

describe("AC-17: only the focused window's active tab", () => {
  it("resolves the focused window's active tab, whichever event fired", async () => {
    const r = rig();
    addWindow(r.f, 1);
    setTab(r.f, 1, { id: 101, url: "https://one.example/a" });
    addWindow(r.f, 2); // window 2 is now the focused one
    setTab(r.f, 2, { id: 202, url: "https://two.example/b" });
    r.resolver.resolve();
    await r.tick();
    expect(r.observed.map((o) => [o.tabId, o.host])).toEqual([[202, "two.example"]]);
    expect(r.f.calls).toEqual(["windows.getLastFocused", "tabs.query:2"]);
  });

  it("one segment-worth of observation per window switch", async () => {
    const r = rig();
    addWindow(r.f, 1);
    setTab(r.f, 1, { id: 101, url: "https://one.example/a" });
    addWindow(r.f, 2);
    setTab(r.f, 2, { id: 202, url: "https://two.example/b" });
    for (const focus of [1, 2, 1]) {
      addWindow(r.f, focus);
      r.resolver.resolve();
      await r.tick();
      r.timers.advance(2_000);
    }
    // One observation per switch, even though neither tab changed: switching back to
    // an unchanged tab is still a context change (see the resolver's dedup note).
    expect(r.observed.map((o) => o.host)).toEqual(["one.example", "two.example", "one.example"]);
  });

  it("stops when no window is focused, and emits FocusChanged(false)", async () => {
    const r = rig();
    addWindow(r.f, 1, { focused: false });
    setTab(r.f, 1);
    r.resolver.resolve();
    await r.tick();
    expect(r.observed).toEqual([]);
    expect(r.resolver.stats().focused).toBe(false);
    expect(r.f.calls).toEqual(["windows.getLastFocused"]); // no tabs.query
  });

  it("ignores devtools and popup windows", async () => {
    for (const type of ["devtools", "popup"]) {
      const r = rig();
      addWindow(r.f, 1, { type });
      setTab(r.f, 1);
      r.resolver.resolve();
      await r.tick();
      expect(r.observed, type).toEqual([]);
      expect(r.f.calls, type).toEqual(["windows.getLastFocused"]);
    }
  });

  it("no window and no active tab are both no-ops", async () => {
    const empty = rig();
    empty.resolver.resolve();
    await empty.tick();
    expect(empty.observed).toEqual([]);

    const noTab = rig();
    addWindow(noTab.f, 1);
    noTab.resolver.resolve();
    await noTab.tick();
    expect(noTab.observed).toEqual([]);
  });
});

describe("coalescing (§2.3 step 1)", () => {
  it("many resolves inside the window collapse into one run", async () => {
    const r = rig();
    addWindow(r.f, 1);
    setTab(r.f, 1);
    for (let i = 0; i < 25; i++) r.resolver.resolve();
    await r.tick();
    expect(r.f.calls.filter((c) => c === "windows.getLastFocused")).toHaveLength(1);
    expect(r.observed).toHaveLength(1);
  });

  it("latest wins: the run reads the state at the end of the window", async () => {
    const r = rig();
    addWindow(r.f, 1);
    setTab(r.f, 1, { url: "https://one.example/a" });
    r.resolver.resolve();
    setTab(r.f, 1, { url: "https://two.example/b" });
    r.resolver.resolve();
    await r.tick();
    expect(r.observed.map((o) => o.host)).toEqual(["two.example"]);
  });
});

describe("dedup (§3.1 step 8, AC-18)", () => {
  it("50 identical title updates produce one observation", async () => {
    const r = rig();
    addWindow(r.f, 1);
    setTab(r.f, 1);
    for (let i = 0; i < 50; i++) {
      r.resolver.resolve();
      await r.tick();
      r.timers.advance(RATE_LIMIT_MS + 1);
    }
    expect(r.observed).toHaveLength(1);
  });

  it("a placeholder title then the real title are two observations", async () => {
    const r = rig();
    addWindow(r.f, 1);
    setTab(r.f, 1, { url: "https://www.youtube.com/watch?v=abc", title: "YouTube" });
    r.resolver.resolve();
    await r.tick();
    r.timers.advance(RATE_LIMIT_MS + 1);
    setTab(r.f, 1, { url: "https://www.youtube.com/watch?v=abc", title: "Lecture 3 - YouTube" });
    r.resolver.resolve();
    await r.tick();
    expect(r.observed.map((o) => o.flags.placeholder)).toEqual([true, false]);
    expect(r.observed.every((o) => o.host === "youtube.com")).toBe(true);
  });

  it("the dedup memory is capped and evicts the oldest entry", async () => {
    const r = rig();
    addWindow(r.f, 1);
    for (let i = 0; i < DEDUP_MAX + 20; i++) {
      setTab(r.f, 1, { id: 1_000 + i, url: `https://h${i}.example/x` });
      r.resolver.resolve();
      await r.tick();
      r.timers.advance(RATE_LIMIT_MS + 1);
    }
    expect(r.resolver.stats().dedup).toBe(DEDUP_MAX);
  });

  it("forgetTab, forgetWindow and clearAll drop entries", async () => {
    const r = rig();
    addWindow(r.f, 1);
    setTab(r.f, 1, { id: 101 });
    r.resolver.resolve();
    await r.tick();
    expect(r.resolver.stats().dedup).toBe(1);
    r.resolver.forgetTab(999);
    expect(r.resolver.stats().dedup).toBe(1);
    r.resolver.forgetTab(101);
    expect(r.resolver.stats().dedup).toBe(0);

    r.timers.advance(RATE_LIMIT_MS + 1);
    setTab(r.f, 1, { id: 101, url: "https://b.example/2" });
    r.resolver.resolve();
    await r.tick();
    r.resolver.forgetWindow(2);
    expect(r.resolver.stats().dedup).toBe(1);
    r.resolver.forgetWindow(1);
    expect(r.resolver.stats().dedup).toBe(0);

    r.timers.advance(RATE_LIMIT_MS + 1);
    setTab(r.f, 1, { id: 101, url: "https://c.example/3" });
    r.resolver.resolve();
    await r.tick();
    expect(r.resolver.stats().dedup).toBe(1);
    r.resolver.clearAll();
    expect(r.resolver.stats().dedup).toBe(0);
  });

  it("after the dedup entry is gone, the same context is observed again (the SW-restart case)", async () => {
    const r = rig();
    addWindow(r.f, 1);
    setTab(r.f, 1, { id: 101 });
    r.resolver.resolve();
    await r.tick();
    r.resolver.clearAll();
    r.timers.advance(RATE_LIMIT_MS + 1);
    r.resolver.resolve();
    await r.tick();
    expect(r.observed).toHaveLength(2);
  });
});

describe("the per-tab rate limit (§2.3 step 4, T11)", () => {
  it("a title flood inside 1 s is deferred, not dropped: one FINAL observation", async () => {
    const r = rig();
    addWindow(r.f, 1);
    setTab(r.f, 1, { id: 101, url: "https://live.example/feed", title: "0 new" });
    r.resolver.resolve();
    await r.tick();
    expect(r.observed.map((o) => o.volatile?.title)).toEqual(["0 new"]);

    for (let i = 1; i <= 40; i++) {
      r.timers.advance(10);
      setTab(r.f, 1, { id: 101, url: "https://live.example/feed", title: `${i} new` });
      r.resolver.resolve();
      await r.tick(0);
    }
    // The deferral timer fires once the 1 s window has passed.
    await r.tick(RATE_LIMIT_MS);
    expect(r.observed).toHaveLength(2);
    expect(r.observed[1]?.volatile?.title).toBe("40 new");
  });

  it("a URL change is never rate-limited", async () => {
    const r = rig();
    addWindow(r.f, 1);
    setTab(r.f, 1, { id: 101, url: "https://a.example/1" });
    r.resolver.resolve();
    await r.tick();
    r.timers.advance(10);
    setTab(r.f, 1, { id: 101, url: "https://b.example/2" });
    r.resolver.resolve();
    await r.tick();
    expect(r.observed.map((o) => o.host)).toEqual(["a.example", "b.example"]);
  });
});

describe("drops and failures", () => {
  it("an excluded page still produces an observation, with no host", async () => {
    const r = rig();
    addWindow(r.f, 1);
    setTab(r.f, 1, { url: "https://mail.google.com/mail/u/0", title: "Inbox (3)" });
    r.resolver.resolve();
    await r.tick();
    expect(r.observed[0]?.host).toBeUndefined();
    expect(r.observed[0]?.flags.excluded).toBe(true);
    expect(r.observed[0]?.volatile).toBeUndefined();
  });

  it("a private tab with monitoring off is dropped before the engine", async () => {
    const r = rig();
    addWindow(r.f, 1, { incognito: true });
    setTab(r.f, 1, { incognito: true, url: "https://secret.example/x" });
    r.resolver.resolve();
    await r.tick();
    expect(r.observed).toEqual([]);
  });

  it("a private tab with monitoring on is observed with no host", async () => {
    const r = rig({ incognitoMonitoring: true });
    addWindow(r.f, 1, { incognito: true });
    setTab(r.f, 1, { incognito: true, url: "https://secret.example/x", title: "Secret page" });
    r.resolver.resolve();
    await r.tick();
    expect(r.observed).toHaveLength(1);
    expect(r.observed[0]?.flags.ephemeral).toBe(true);
    expect(r.observed[0]?.host).toBeUndefined();
    expect(JSON.stringify(r.observed)).not.toContain("secret.example");
  });

  it("a malformed URL records a code only, never the URL", async () => {
    const r = rig();
    addWindow(r.f, 1);
    setTab(r.f, 1, { url: "https://" });
    r.resolver.resolve();
    await r.tick();
    expect(r.observed).toEqual([]);
    expect(r.diag).toEqual(["E_OBS_MALFORMED_URL"]);
  });

  it("a rejecting Chrome call records E_OBS_RESOLVE and nothing else", async () => {
    const r = rig();
    addWindow(r.f, 1);
    setTab(r.f, 1);
    r.f.broken = true;
    r.resolver.resolve();
    await r.tick();
    expect(r.observed).toEqual([]);
    expect(r.diag).toEqual(["E_OBS_RESOLVE"]);
  });

  // Review M2: before the fix the context was marked current *before* the submit, so a
  // single failed submit deduped the retry away for ever and the segment never opened.
  it("a refused submit records E_OBS_SUBMIT and the next event retries the same context", async () => {
    const r = rig({ reply: (n) => Promise.resolve({ ok: n > 1 }) });
    addWindow(r.f, 1);
    setTab(r.f, 1, { url: "https://docs.example.com/a", title: "A" });
    r.resolver.resolve();
    await r.tick();
    expect(r.observed.length).toBe(1);
    expect(r.diag).toEqual(["E_OBS_SUBMIT"]);
    // Nothing changed in Chrome: the very same context must reach the engine again.
    r.resolver.resolve();
    await r.tick();
    expect(r.observed.length).toBe(2);
    expect(r.observed[1]?.host).toBe("docs.example.com");
    expect(r.diag).toEqual(["E_OBS_SUBMIT"]);
    // ... and now that it was accepted, a repeat is deduped again.
    r.resolver.resolve();
    await r.tick();
    expect(r.observed.length).toBe(2);
  });

  it("a rejected submit is E_OBS_SUBMIT, not E_OBS_RESOLVE", async () => {
    const r = rig({ reply: () => Promise.reject(new Error("queue")) });
    addWindow(r.f, 1);
    setTab(r.f, 1);
    r.resolver.resolve();
    await r.tick();
    expect(r.diag).toEqual(["E_OBS_SUBMIT"]);
  });

  it("focusChanged(false) cancels a pending run", async () => {
    const r = rig();
    addWindow(r.f, 1);
    setTab(r.f, 1);
    r.resolver.resolve();
    await Promise.resolve();
    await Promise.resolve();
    r.resolver.focusChanged(false);
    r.timers.advance(COALESCE_MS * 4);
    await r.resolver.settled();
    expect(r.observed).toEqual([]);
    r.resolver.focusChanged(true);
    expect(r.resolver.stats().focused).toBe(true);
  });
});
