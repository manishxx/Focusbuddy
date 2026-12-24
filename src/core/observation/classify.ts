/**
 * Day 09's preliminary classifier (OBSERVATION_SPEC §9).
 *
 * The real relevance classifier is ARCHITECTURE §5.3 and arrives on **Day 11**; the
 * drift evaluator (§5.4) on Day 12. To keep the pipeline runnable and honest in
 * between, this implements §5.3 **steps 1–3 only**:
 *
 * | Input | Result |
 * |---|---|
 * | excluded | EXCLUDED / `excluded` |
 * | internal | EXCLUDED / `internal` |
 * | ephemeral (private window) | UNCERTAIN / `ephemeral` |
 * | placeholder title | UNCERTAIN / `placeholder` |
 * | anything else | UNCERTAIN / `unclassified` |
 *
 * It therefore **never** produces RELEVANT or LIKELY_IRRELEVANT. UNCERTAIN alone
 * never starts drift (D-004) and `lastRelevant` only moves on RELEVANT, so no
 * intervention can fire from an unclassified page. That is a deliberate safe
 * default, and `tests/unit/observation/classify.test.ts` asserts it.
 *
 * `unclassified` is removed from `ReasonCode` on **Day 11**, when steps 4–10 land.
 */
import type { Classification, Observation } from "./types";

export function classifyPreliminary(obs: Observation): Classification {
  const f = obs.flags;
  // Step 1: exclusion beats everything, including an allowlist or an override.
  if (f.excluded) return { class: "EXCLUDED", reason: "excluded" };
  // Step 2: our own pages and browser pages are neutral.
  if (f.internal) return { class: "EXCLUDED", reason: "internal" };
  // FR-M5: a private window is time accounting only, never a judgement.
  if (f.ephemeral) return { class: "UNCERTAIN", reason: "ephemeral" };
  // Step 3: the page has not said what it is yet.
  if (f.placeholder) return { class: "UNCERTAIN", reason: "placeholder" };
  return { class: "UNCERTAIN", reason: "unclassified" };
}
