# Day 13 — Session A (plan and design)

Date 2026-12-29. Architect: main session (Claude Opus 5; exact version unknown).

## What I read first
`project-management/CURRENT_STATE.md`, the Day 13 rows of `FEATURE_REGISTRY.md` and `TASK_BOARD.md`,
then only what the task needed: PRD FR-P1–P4 and AC-13/16/30, UX_GUIDELINES §1–§4 and §7,
`src/core/session/snapshot.ts`, `src/shell/messaging/router.ts`, the message bank, and the whole of
`src/ui/` — which turned out to be four React files and a placeholder sentence.

## Facts I checked rather than assumed
- **The router dispatches far less than it accepts.** `CONTRACT_TYPES` lists 31 types; today the
  engine answers `session.*`, `break.*`, `prefs.get`, `diag.get`, `parse.intent` and `data.deleteAll`.
  `summary.get` and `recorded.view` reply `not_implemented`. This decided the day's scope more than
  any design preference: the panel can only offer what the engine will answer.
- **There was no UI test tooling at all.** `vitest.config.ts` includes `tests/unit/**/*.test.ts`
  only, the environment is `node`, and neither jsdom nor Testing Library nor axe-core was installed —
  ADR-0007 had named axe-core 4.14.0 as planned, and that version no longer resolves on the registry.
  I installed four dev dependencies myself and pinned them (D-051).
- **The snapshot carries no titles.** Confirmed in `src/core/session/snapshot.ts`, whose header has
  said so since Day 07. This is what forced D-052 and OQ-9.

## What I decided
D-050 (the spec: the panel is a reader, three snapshot states, the whole-minute clock, the
announcement rule), D-051 (the four dev dependencies), D-052 (no live title in the snapshot; OQ-9).

The one I expect to be argued with is the **announcement rule**. U2 says `unsure` gets no
screen-reader announcement, and the obvious implementation — a single `role="status"` region holding
the status words — announces every status including `unsure`, which is the one thing U2 forbids.
Toggling `aria-live` on a live node is unreliable across screen readers, so the spec puts the same
words in two nodes and populates exactly one. It is slightly ugly, and it is testable, which is the
trade I wanted: U2 has been a sentence in a design document for nine days and is now an assertion.

## Scope I refused
The intervention card, the relevant flow, the summary screen, settings and onboarding. The first
cannot be built (no intervention exists in the snapshot until Day 15); the third would need a router
command that answers `not_implemented` today and is scheduled for Days 20–21. Building any of them
would mean inventing state the engine does not publish, which is exactly what §1 of the spec forbids.

## Correction to my own records
Three fields in `CURRENT_STATE.md` were stale: "last successful commit" and the GitHub sync line
still named `7a0ffe1` and run #7 from Day 09, and the branch line named Day 12's branch. I had been
updating the day fields each day and not those. Corrected to `b0a572e` and run #10, checked against
`git log` and the Actions API rather than retyped from memory. `README.md`'s status block is stale
the same way — it still says there is no classifier and no interface — and is rewritten in Session C,
once there is a real interface to describe.
