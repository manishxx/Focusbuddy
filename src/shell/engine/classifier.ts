/**
 * The classifier the engine hands to the reducer (CLASSIFIER_SPEC §2).
 *
 * `TopicContext` is derived, **memoised per service-worker evaluation** and a pure
 * function of `SessionConfig`. The engine is created once per evaluation and closes over
 * this, so the port keeps its two-argument shape and no call site changes.
 *
 * The spec says "built once per service-worker evaluation". Taken literally that is
 * impossible: the engine is created before Startup has read `session.active`, so there is
 * no config yet, and the config can change during the evaluation (`session.start` creates
 * one, `session.updateNote` edits the objective and the next step, both of which feed the
 * vocabulary, FR-C4). So it is built lazily and rebuilt only when the config it is a
 * function of actually changes — once per evaluation in the ordinary case, and never
 * stale. Reported to the architect.
 *
 * The memo key contains the task label: it lives in the service worker's memory for the
 * life of one evaluation and is never stored, exactly like the shell's dedup key
 * (D-028, OBSERVATION_SPEC §3.4).
 */
import { buildTopicContext, CLASSIFY_FAILED_DIAG, classifyPage, type TopicContext } from "../../core/classify";
import type { Classification, Observation } from "../../core/observation";
import type { ActiveSession, ActiveState } from "../../core/types";

/** Everything the vocabulary and the mixed-use map are derived from (FR-C4). */
function topicKey(session: ActiveSession): string {
  return JSON.stringify([
    session.id,
    session.taskLabel,
    session.objective,
    session.nextStep ?? "",
    session.keywords,
    session.allowedHosts,
  ]);
}

export type ClassifierOptions = {
  /**
   * Records a diag code (D-041 m5). The engine passes a best-effort append to
   * `repos.diag`; absent in tests that do not care. Never given user data — a code only.
   */
  onError?: (code: string) => void;
};

export function createClassifier(
  options: ClassifierOptions = {},
): (obs: Observation, state: ActiveState) => Classification {
  let cached: { key: string; topic: TopicContext } | null = null;
  const report = (code: string): void => {
    if (options.onError === undefined) return;
    try {
      options.onError(code);
    } catch {
      // A diag hook must never fail an input.
    }
  };
  return (obs, state) => {
    // D-041 m4: total, like everything it wraps. `buildTopicContext` and `classifyPage`
    // are total on their own, but `topicKey` stringifies a state this function does not
    // own, so the wrapper carries the same guarantee rather than assuming its input.
    try {
      const key = topicKey(state.session);
      if (cached === null || cached.key !== key) cached = { key, topic: buildTopicContext(state.session) };
      return classifyPage(obs, state, cached.topic, report);
    } catch {
      report(CLASSIFY_FAILED_DIAG);
      return { class: "UNCERTAIN", reason: "placeholder", confidence: "high" };
    }
  };
}
