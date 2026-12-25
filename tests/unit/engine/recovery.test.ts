// DRIFT_SPEC §4 / FR-R1 / AC-07: the recovery acknowledgement. The core says *that*
// the user came back; this is the shell deciding what to say, in FR-R1's order, and
// reading the tab title live so that nothing title-derived is ever stored (D-028).
import { describe, expect, it } from "vitest";
import { liveTitle, recoveryText, showRecovery, type TitleGate } from "../../../src/shell/engine/recovery";
import { buildTopicContext, classifyPage } from "../../../src/core/classify";
import type { Classification, Observation, ObserveContext } from "../../../src/core/observation";
import type { TabTitlePort } from "../../../src/shell/engine/ports";
import type { ActiveState } from "../../../src/core/types";
import { command, engineFor, fakePorts, harness, sessionIdOf, startDraft, T0, MIN } from "./fakes";
import type { Effect, ReduceContext, SessionInput } from "../../../src/core/session";

/** A state with a next step, an objective and a last RELEVANT tab. */
function state(over: Partial<ActiveState> = {}, session: Partial<ActiveState["session"]> = {}): ActiveState {
  return {
    schemaVersion: 1,
    session: {
      taskLabel: "Write report",
      objective: "Finish the draft",
      allowedHosts: ["docs.example.com"],
      keywords: ["report"],
      mode: "gentle",
      id: "s1",
      state: "ACTIVE",
      startedAt: T0,
      plannedMin: 60,
      extensionsMin: 0,
      pauses: [],
      ...session,
    },
    lastSeenAt: T0 + MIN,
    attention: "ACTIVE_INPUT",
    attentionSince: T0,
    idleState: "active",
    browserFocused: true,
    awayMs: 0,
    notified: {},
    drift: { phase: "ON_TASK", since: T0, accumulatedMs: 0 },
    lastRelevant: { tabId: 7, host: "docs.example.com", at: T0 + MIN },
    policy: { level: 0, deliveredAt: [], sessionCount: 0, repeatsByEpisode: {} },
    sessionOverrides: [],
    segSeq: 1,
    ...over,
  };
}

type Tab = { url?: string; title?: string; windowId?: number; incognito?: boolean };

const tabPort = (value: Tab | null | Error): TabTitlePort => ({
  read: () => (value instanceof Error ? Promise.reject(value) : Promise.resolve(value)),
});

const page = { url: "https://docs.example.com/report/q4", title: "Quarterly report draft" };

/**
 * ADR-0008 / review C1: the gate is the real pipeline. These tests give it the real
 * `observe()` context and the real classifier — a stub here would be the second
 * implementation of the exclusion rule that the ADR forbids.
 */
const observeContext = (over: Partial<ObserveContext> = {}): ObserveContext => ({
  incognitoMonitoring: false,
  userExclusions: [],
  ownExtensionOrigin: "chrome-extension://fbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfb",
  ...over,
});

const classify = (obs: Observation, st: ActiveState): Classification =>
  classifyPage(obs, st, buildTopicContext(st.session));

/** The deps the title gate takes, with everything real except the tab itself. */
const gate = (
  value: Tab | null | Error,
  over: { ctx?: Partial<ObserveContext>; classify?: typeof classify } = {},
): TitleGate => ({
  tabs: tabPort(value),
  observeContext: () => Promise.resolve(observeContext(over.ctx)),
  classify: over.classify ?? classify,
});

describe("FR-R1: the order of the three sources", () => {
  it("1. the next-step note wins", () => {
    const st = state({}, { nextStep: "Outline section 2" });
    expect(recoveryText(st, "Quarterly report draft", false)).toEqual({
      key: "recovery.nextStep",
      vars: { task: "Write report", nextStep: "Outline section 2" },
    });
  });

  it("2. then the live title", () => {
    expect(recoveryText(state(), "Quarterly report draft", false)).toEqual({
      key: "recovery.lastTitle",
      vars: { task: "Write report", lastTitle: "Quarterly report draft" },
    });
  });

  it("3. then the objective", () => {
    expect(recoveryText(state(), undefined, false)).toEqual({
      key: "recovery.objective",
      vars: { task: "Write report", objective: "Finish the draft" },
    });
  });

  it("an empty note falls through rather than showing a blank line", () => {
    const st = state({}, { nextStep: "   " });
    expect(recoveryText(st, undefined, false).key).toBe("recovery.objective");
  });

  it("a private notification carries no task, note, title or objective", () => {
    const st = state({}, { nextStep: "Outline section 2" });
    const t = recoveryText(st, "Quarterly report draft", true);
    expect(t).toEqual({ key: "recovery.generic", vars: {} });
  });
});

describe("the live title (D-015, D-028)", () => {
  it("is read from the last RELEVANT tab at that moment", async () => {
    expect(await liveTitle(state(), gate(page))).toBe("Quarterly report draft");
  });

  it("a tab that has gone away falls through", async () => {
    expect(await liveTitle(state(), gate(null))).toBeUndefined();
    expect(await liveTitle(state(), gate(new Error("No tab with id")))).toBeUndefined();
  });

  it("a tab that has navigated elsewhere falls through", async () => {
    // The acknowledgement must never quote the title of whatever is in that tab now:
    // it may be a page the exclusion list exists never to look at.
    const moved = { url: "https://bank.example.com/accounts", title: "Your balance" };
    expect(await liveTitle(state(), gate(moved))).toBeUndefined();
    // And the case only the host comparison can catch: a page that is not excluded,
    // not internal, not a placeholder, and that the classifier is happy to call
    // RELEVANT — it is simply not the tab the state recorded.
    const elsewhere = { url: "https://notes.example.com/report", title: "Quarterly report draft" };
    expect(await liveTitle(state(), gate(elsewhere))).toBeUndefined();
  });

  it("a placeholder or empty title falls through", async () => {
    expect(await liveTitle(state(), gate({ url: page.url, title: "   " }))).toBeUndefined();
    expect(await liveTitle(state(), gate({ url: page.url, title: "Loading…" }))).toBeUndefined();
    // The real classifier answers UNCERTAIN for a placeholder, so the line above would
    // pass even without the flag check. The gate's own rule must not depend on that:
    // with a classifier that says RELEVANT, a loading title is still not quoted (SD-5).
    const yes = (): Classification => ({ class: "RELEVANT", reason: "allowed_host", confidence: "high" });
    expect(await liveTitle(state(), gate({ url: page.url, title: "Loading…" }, { classify: yes }))).toBeUndefined();
    expect(await liveTitle(state(), gate({ url: page.url, title: "Untitled" }, { classify: yes }))).toBeUndefined();
  });

  it("a tab with no url, no lastRelevant, or no port at all falls through", async () => {
    expect(await liveTitle(state(), gate({ title: "Quarterly report draft" }))).toBeUndefined();
    const noLast = state();
    delete noLast.lastRelevant;
    expect(await liveTitle(noLast, gate(page))).toBeUndefined();
    expect(await liveTitle(state(), { observeContext: () => Promise.resolve(observeContext()), classify })).toBe(
      undefined,
    );
  });

  it("a www. host still matches the stored host (one normaliser, D-031)", async () => {
    const withWww = { url: "https://www.docs.example.com/report", title: "Quarterly report draft" };
    expect(await liveTitle(state(), gate(withWww))).toBe("Quarterly report draft");
  });
});

/**
 * Review C1 / ADR-0008. The host comparison is a pre-filter, not the test: exclusion is
 * not host-scoped. Each of these is **the same host the state recorded**, which the old
 * gate waved through, and each one is a page this product exists never to look at.
 */
describe("the C1 gate: the live title goes through observe() and the classifier", () => {
  it.each([
    ["a search for a sensitive term", "https://docs.example.com/search?q=divorce+lawyer", "divorce lawyer - Search"],
    ["a login page", "https://docs.example.com/login", "Sign in"],
    ["a sensitive path", "https://docs.example.com/account/bank-details", "Your account"],
    ["a hash-routed search", "https://docs.example.com/#/search?q=depression", "Results"],
  ])("rejects %s on the recorded host", async (_what, url, title) => {
    expect(await liveTitle(state(), gate({ url, title }))).toBeUndefined();
  });

  it("rejects a host the user excluded themselves, which no bundled list knows", async () => {
    expect(await liveTitle(state(), gate(page, { ctx: { userExclusions: ["docs.example.com"] } }))).toBeUndefined();
  });

  it("rejects an incognito tab even when incognito monitoring is on (FR-M5)", async () => {
    const priv = { ...page, incognito: true };
    expect(await liveTitle(state(), gate(priv))).toBeUndefined();
    expect(await liveTitle(state(), gate(priv, { ctx: { incognitoMonitoring: true } }))).toBeUndefined();
  });

  it("rejects one of our own pages", async () => {
    const own = {
      url: "chrome-extension://fbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfb/panel.html",
      title: "Focus Buddy",
    };
    expect(
      await liveTitle({ ...state(), lastRelevant: { tabId: 7, host: "docs.example.com", at: T0 } }, gate(own)),
    ).toBe(undefined);
  });

  it("rejects a page that is no longer RELEVANT, even on the recorded host", async () => {
    // Same host, nothing excluded — but the classifier says UNCERTAIN, so the
    // acknowledgement does not quote it. One classifier, one answer.
    const st = state({}, { allowedHosts: [], keywords: [] });
    const unrelated = { url: "https://docs.example.com/misc", title: "Sourdough starter guide" };
    expect(await liveTitle(st, gate(unrelated))).toBeUndefined();
    // And the control: the same host and the same session, with a title the task's own
    // vocabulary matches, is still allowed through — the gate is not refusing everything.
    expect(await liveTitle(st, gate(page))).toBe("Quarterly report draft");
  });

  it("falls through when the gate cannot be evaluated, and never guesses", async () => {
    const failing: TitleGate = {
      tabs: tabPort(page),
      observeContext: () => Promise.reject(new Error("prefs unavailable")),
      classify,
    };
    expect(await liveTitle(state(), failing)).toBeUndefined();
    // No context and no classifier at all: the same answer, not the title.
    expect(await liveTitle(state(), { tabs: tabPort(page), classify })).toBeUndefined();
    expect(
      await liveTitle(state(), { tabs: tabPort(page), observeContext: () => Promise.resolve(observeContext()) }),
    ).toBeUndefined();
    // A classifier that throws is "cannot be evaluated" too (D-041 m4).
    expect(
      await liveTitle(
        state(),
        gate(page, {
          classify: () => {
            throw new Error("boom");
          },
        }),
      ),
    ).toBeUndefined();
  });
});

describe("showRecovery", () => {
  const shown: Array<{ id: string; content: { title: string; message: string } }> = [];
  const show = async (id: string, content: { title: string; message: string }): Promise<void> => {
    shown.push({ id, content });
    return Promise.resolve();
  };

  it("shows one notification per session, with the assembled text", async () => {
    shown.length = 0;
    await showRecovery(
      state(),
      { sessionId: "s1", episodeId: "e1" },
      {
        ...gate(page),
        show,
        privateNotifications: false,
      },
    );
    expect(shown).toHaveLength(1);
    expect(shown[0]?.id).toBe("fb.recovery.s1");
    expect(shown[0]?.content.title).toBe("Welcome back");
    expect(shown[0]?.content.message).toBe("Back on Write report. You were on: Quarterly report draft");
    // The episode id is a join key for Day 15, not something the user is shown.
    expect(JSON.stringify(shown[0])).not.toContain("e1");
  });

  it("reads no tab at all when the next-step note answers it (FR-R1 order)", async () => {
    shown.length = 0;
    let reads = 0;
    const counting: TabTitlePort = {
      read: () => {
        reads += 1;
        return Promise.resolve(page);
      },
    };
    await showRecovery(
      state({}, { nextStep: "Outline section 2" }),
      { sessionId: "s1", episodeId: "e1" },
      {
        ...gate(page),
        tabs: counting,
        show,
        privateNotifications: false,
      },
    );
    expect(reads).toBe(0);
    expect(shown[0]?.content.message).toBe("Welcome back to Write report. Next step: Outline section 2");
  });

  it("reads no tab for a private notification either", async () => {
    shown.length = 0;
    let reads = 0;
    const counting: TabTitlePort = {
      read: () => {
        reads += 1;
        return Promise.resolve(page);
      },
    };
    await showRecovery(
      state(),
      { sessionId: "s1", episodeId: "e1" },
      {
        ...gate(page),
        tabs: counting,
        show,
        privateNotifications: true,
      },
    );
    expect(reads).toBe(0);
    expect(shown[0]?.content.message).toBe("Your session is here. Pick up where it suits you.");
  });

  it("shows nothing for a state that is gone or belongs to another session", async () => {
    shown.length = 0;
    await showRecovery(null, { sessionId: "s1", episodeId: "e1" }, { show, privateNotifications: false });
    await showRecovery(state(), { sessionId: "other", episodeId: "e1" }, { show, privateNotifications: false });
    expect(shown).toEqual([]);
  });
});

describe("the engine runs the effect", () => {
  it("turns ShowRecovery into one notification, and a failure into a diag code", async () => {
    const h = await harness();
    const ports = fakePorts();
    let emit = false;
    // The Day 12 reducer emits this only after 20 s of RELEVANT time; the engine's job
    // is just to run it, so the effect is injected (the same trick the Day 07 tests use).
    const engine = engineFor(h, ports, {
      reduce: (st: ActiveState | null, input: SessionInput, ctx: ReduceContext) => {
        const base = realReduce(st, input, ctx);
        if (!emit || base.state === null) return base;
        const fx: Effect[] = [
          ...base.effects,
          { type: "ShowRecovery", sessionId: base.state.session.id, episodeId: "ep1" },
        ];
        return { ...base, effects: fx };
      },
      ports: { ...ports, tabs: tabPort(page) },
    });
    const started = await engine.enqueue(command("session.start", startDraft));
    const id = sessionIdOf(started);
    emit = true;
    await engine.enqueue({ kind: "tick" });
    expect(ports.notifications.created).toContain(`fb.recovery.${id}`);
    const content = ports.notifications.live.get(`fb.recovery.${id}`);
    // No lastRelevant on a session that has seen no observation: the objective is used.
    expect(content?.message).toBe("Back on Write report. Goal: Finish the draft");

    ports.broken = true;
    await engine.enqueue({ kind: "tick" });
    const codes = (await h.repos.diag.list()).map((e) => e.code);
    expect(codes).toContain("E_FX_RECOVERY");
    h.close();
  });
});

// Imported late so the fake above can wrap it.
import { reduceSession as realReduce } from "../../../src/core/session";
