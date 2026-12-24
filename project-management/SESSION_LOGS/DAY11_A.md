# Day 11 — Session A (plan and design)

Branch `feat/day-11-classifier`, cut from `96318e5`.

## Output
`docs/CLASSIFIER_SPEC.md` v1.0 — ARCHITECTURE §5.3 steps 4–10, FR-C1 to FR-C7. Decisions D-038 and
D-039 (OQ-3 closed).

## The judgement the whole spec turns on
A wrong RELEVANT is worse than an UNCERTAIN: it makes the product silently useless, because the user
drifts and nothing says anything. A wrong LIKELY_IRRELEVANT is worse in the other direction: it
interrupts someone who was working. So LIKELY_IRRELEVANT needs a positive reason — a distraction
rule or a host nobody mentioned — never the mere absence of evidence on an allowed host. Every
ordering call in §3 resolves that way, and the step order is asserted pairwise rather than left to
read correctly.

## Two traps written into the spec before anyone can fall into them
- **`unclassified` is removed as a producible reason but stays accepted by the validators.** A live
  `ActiveState.current.reason` or a stored `Segment.reason` from the Day 09/10 builds may hold it;
  dropping it from the accepted set would invalidate those records and end a running session as
  corrupt. That is exactly D-036's M4, found in review last day and now pre-empted.
- **Nothing new is stored.** The vocabulary and the mixed-use map are derived per service-worker
  wake from `SessionConfig`, so there is no schema change and no migration to get wrong.

## OQ-3
Closed as a format with an empty registry. Bundling term lists I cannot validate would ship
confident wrong RELEVANT judgements; an empty registry leaves Scenario B at UNCERTAIN, which the PRD
already names as a known limit and which never interrupts anyone.

## Next
Session B: one `opus` implementer, bounded to `src/core/classify/`, the classifier's call sites and
its tests. The reviewer will be a different agent.
