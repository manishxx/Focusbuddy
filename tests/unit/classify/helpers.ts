// Shared builders for the classifier tests (CLASSIFIER_SPEC).
//
// The `ActiveState` comes from the real reducer via the session helpers, so a fixture is
// judged against the state shape the product actually stores, not a hand-written stub.
import { buildTopicContext, type TopicContext } from "../../../src/core/classify";
import type { Observation } from "../../../src/core/observation";
import type { ActiveState, Override } from "../../../src/core/types";
import { started, T0 } from "../session/helpers";

export { T0 };

/** The PRD §3 reference session: "finish the first four chapters of Pattern Recognition". */
export const REFERENCE_DRAFT = {
  taskLabel: "Study Pattern Recognition",
  objective: "Finish chapters 1-4",
  allowedHosts: ["claude.ai", "classroom.google.com", "scholar.google.com", "youtube.com"],
  keywords: ["pattern recognition"],
  plannedMin: 180,
};

export function state(
  draft: Record<string, unknown> = REFERENCE_DRAFT,
  overrides: readonly Override[] = [],
): ActiveState {
  const base = started(T0, draft);
  return overrides.length === 0 ? base : { ...base, sessionOverrides: [...overrides] };
}

export function topicOf(st: ActiveState): TopicContext {
  return buildTopicContext(st.session);
}

/** `undefined` is explicit on every field: the tests drive "no host" and "no title". */
export type ObsOptions = {
  host?: string | undefined;
  title?: string | undefined;
  /** Omit `volatile` entirely (an excluded/internal/ephemeral observation, or no title). */
  noVolatile?: boolean | undefined;
  flags?: Partial<Observation["flags"]> | undefined;
  tabId?: number | undefined;
};

export function obs(options: ObsOptions = {}): Observation {
  const { host, title, noVolatile, flags, tabId } = options;
  return {
    tabId: tabId ?? 1,
    at: T0 + 1_000,
    flags: { excluded: false, internal: false, placeholder: false, ephemeral: false, ...flags },
    ...(host !== undefined && { host }),
    ...(noVolatile === true ? {} : { volatile: { title: title ?? "" } }),
  };
}
