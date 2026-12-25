/**
 * The recovery acknowledgement (DRIFT_SPEC §4, FR-R1, AC-07).
 *
 * The core decides *that* the user recovered and emits `ShowRecovery {sessionId,
 * episodeId}` with no text in it. The text is assembled here, in the order FR-R1
 * fixes:
 *
 *   1. the next-step note;
 *   2. the last RELEVANT tab's **live** title, read with `tabs.get` at this moment;
 *   3. the objective.
 *
 * A source that is missing falls through to the next one.
 *
 * **The gate on the live title is the observation pipeline itself** (ADR-0008, review
 * C1). The url and title that come back from `tabs.get` are fed through the same
 * `observe()` and the same classifier every other page goes through, and the title is
 * used only when that yields an observation which is not excluded, not internal, not
 * ephemeral, not a placeholder, and classifies RELEVANT. A host comparison is kept as
 * a cheap pre-filter — it answers "is this still the tab we recorded?" — but it is
 * *not* the privacy test: exclusion fires on paths, query terms, fragments and title
 * terms as well as hosts, so a same-host `/search?q=…` or `/account/bank-details` is
 * excluded while its host compares equal. There is deliberately no second copy of the
 * exclusion rule here. When the gate cannot be evaluated at all — no observe context,
 * no classifier, a failed read — the title is dropped and the text falls through to
 * the objective. Never guess.
 *
 * **The title is read, used once and dropped** (D-015, D-028). It is never persisted,
 * never logged and never put in the snapshot by this module; it exists for the length
 * of one notification call. The `RawObservation` built here is in memory only, exactly
 * like the one the resolver builds for an ordinary context change.
 *
 * Day 12 shows the acknowledgement through the existing notification channel only: no
 * escalation, no overlay, no sound (DRIFT_SPEC §4, §7). `privateNotifications` gets
 * the generic line, with no task, note, title or objective in it.
 */
import { observe } from "../../core/observation";
import { notificationIds } from "../../core/session";
import type { Classification, Observation, ObserveContext, RawObservation } from "../../core/observation";
import type { MessageKey } from "../../core/messages";
import type { ActiveState } from "../../core/types";
import type { FxVars } from "../../core/session";
import type { TabTitlePort } from "./ports";
import { text } from "./format";

export type RecoveryText = { key: MessageKey; vars: FxVars };

/** What the title gate needs: the same context and classifier the live pipeline uses. */
export type TitleGate = {
  /** Reads one tab's live url and title. Absent (tests, or a failed read) = no title. */
  tabs?: TabTitlePort;
  /** The shell's cached `ObserveContext` — prefs and our own origin. Absent = no title. */
  observeContext?: () => Promise<ObserveContext>;
  /** The engine's classifier, the very one the reducer gets. Absent = no title. */
  classify?: (obs: Observation, state: ActiveState) => Classification;
};

/**
 * The live title of the last RELEVANT tab, if that tab is still a page this product is
 * allowed to look at and still relevant to the task. See the module comment: the gate
 * is `observe()` plus the classifier, not a host comparison.
 */
export async function liveTitle(state: ActiveState, gate: TitleGate): Promise<string | undefined> {
  const last = state.lastRelevant;
  const { tabs, observeContext, classify } = gate;
  if (last === undefined || tabs === undefined || observeContext === undefined || classify === undefined) {
    return undefined;
  }
  const tab = await tabs.read(last.tabId).catch(() => null);
  if (tab === null) return undefined; // the tab has gone away
  const url = tab.url;
  if (url === undefined) return undefined;
  const ctx = await observeContext().catch(() => null);
  if (ctx === null) return undefined; // the gate cannot be evaluated: fall through
  const raw: RawObservation = {
    tabId: last.tabId,
    windowId: tab.windowId ?? last.tabId,
    url,
    title: tab.title ?? "",
    incognito: tab.incognito ?? false,
    at: last.at,
  };
  const result = observe(raw, ctx);
  if (result.kind !== "observation") return undefined;
  const obs = result.obs;
  const f = obs.flags;
  // `volatile` is absent for an excluded / internal / ephemeral page by construction;
  // the flags are checked anyway, so this reads as the rule it is rather than as a
  // consequence of someone else's `if`.
  if (f.excluded || f.internal || f.ephemeral || f.placeholder) return undefined;
  const title = (obs.volatile?.title ?? "").trim();
  if (title === "") return undefined;
  // Still the same site? A tab that has navigated on is not "the last RELEVANT tab".
  if (obs.host === undefined || obs.host !== last.host) return undefined;
  // And is it still relevant? One classifier, one answer (ADR-0008).
  let verdict: Classification;
  try {
    verdict = classify(obs, state);
  } catch {
    return undefined;
  }
  if (verdict.class !== "RELEVANT") return undefined;
  return title;
}

/**
 * Picks the message and its values. Exported for its own test: the order is the part
 * of FR-R1 that a reviewer should be able to read off one function.
 */
export function recoveryText(state: ActiveState, title: string | undefined, generic: boolean): RecoveryText {
  if (generic) return { key: "recovery.generic", vars: {} };
  const task = state.session.taskLabel;
  const nextStep = state.session.nextStep?.trim();
  if (nextStep !== undefined && nextStep !== "") return { key: "recovery.nextStep", vars: { task, nextStep } };
  if (title !== undefined) return { key: "recovery.lastTitle", vars: { task, lastTitle: title } };
  return { key: "recovery.objective", vars: { task, objective: state.session.objective } };
}

export type RecoveryDeps = TitleGate & {
  show: (id: string, content: { title: string; message: string }) => Promise<void>;
  privateNotifications: boolean;
};

/**
 * Runs the effect. The episode id is not shown to anyone: it is the key Day 15's
 * policy engine will join on, and it is in the effect so that the shell never has to
 * guess which drift this acknowledgement belongs to.
 */
export async function showRecovery(
  state: ActiveState | null,
  effect: { sessionId: string; episodeId: string },
  deps: RecoveryDeps,
): Promise<void> {
  if (state === null || state.session.id !== effect.sessionId) return;
  const generic = deps.privateNotifications;
  // The title is only needed when there is no next-step note (FR-R1's order), so a
  // private notification and a session with a note read no tab at all.
  const needsTitle = !generic && (state.session.nextStep ?? "").trim() === "";
  const title = needsTitle ? await liveTitle(state, deps) : undefined;
  const body = recoveryText(state, title, generic);
  await deps.show(notificationIds(effect.sessionId).recovery, {
    title: text("recovery.title", {}),
    message: text(body.key, body.vars),
  });
}
