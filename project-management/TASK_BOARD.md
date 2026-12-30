# Task board

## Done
- [x] Day 01: PRD, project skeleton, independent review
- [x] Day 02: feasibility spikes, harness, FEASIBILITY.md, independent review; owner/headful manual checks (10 of 19 + sound)
- [x] D03-A1 Component boundaries & data flow
- [x] D03-A2 Persistence choice (ADR-0002, answers OQ-2)
- [x] D03-B1 ARCHITECTURE.md + API_CONTRACTS.md
- [x] D03-B2 DATA_MODEL.md
- [x] D03-B3 SECURITY.md threat model + permission table
- [x] D03-C1 Two independent reviews (38 findings applied); ADR-0001..0006 accepted; PRD v1.0
- [x] D04-A1..A3 Flows, new Day 03 flows, message bank + banned-phrase lint
- [x] D04-B1 Static clickable prototypes
- [x] D04-C1 Independent cognitive-load + WCAG 2.2 AA review (23 + 4 findings applied); UX_GUIDELINES v1.0
- [x] D05 ADR-0007, scaffold, guards, CI, platform facts V1–V8, review + re-check
- [x] D06 Storage layer (validators, repositories, openStorage, deleteAll), review + re-check
- [x] D07 Session state machine, engine, reconciliation, router; AC-02 e2e; review + re-check
- [x] D08 Task parser, site dictionary, parse.intent, 118 fixtures; review + re-check (AC-01)
- [x] D09 Observation pipeline, exclusion data, segments, deleteAll 1–3/7, injection adapter; review + 2 fix rounds (AC-17/18/20, AC-21 partly)
- [x] D10 Idle/focus adapter, attention reducer handling, 2 s unfocus debounce; AC-19 e2e; review + re-check
- [x] D11 Rule-based relevance classifier and topic context; review + re-check
- [x] D12 Drift evaluator and the real session summary; review + re-check (AC-23)
- [x] D13 Side panel (F-009), the first surface a user can see; review (1 Critical, 5 Major, 12 Minor) all applied + re-check

## Waiting on owner (none block Day 14)
- [ ] Remaining manual checks: M2, M4, M5, M8, M11, M13, M16–M19, and M7 with system volume muted. Needs macOS notifications for Chrome turned on
- [ ] Android device available? (PRD OQ-5). Needed before Day 22
- [ ] Approve downloading Chrome for Testing 120 (M22; the Day 05 check was skipped without it)
- [ ] M20 (V7 focus), M21 (toolbar colours) and **M23 (AC-21 in a private window)** in `tests/manual/OWNER_CHECKS.md`

## Next (Day 14 — integration review and the scripted study session)
- [x] D14-A1 `docs/INTEGRATION_SPEC.md`: the seven integration seams no test crosses, the step-by-step study-session script, the AC-10 observation method, and the D-055 fix this day must land first
- [x] D14-B1 The D-055 fix in the builder: `endsAt()` freezes on the open pause whatever the state, and `buildSnapshot` emits `pausedAt` for `ON_BREAK` too — verified by the architect's own probe through the real reducer, plus a negative control (D-060)
- [x] D14-B2 `tests/e2e/study.mjs` — one Chrome, one session, the real clock: panel → router → engine → snapshot → panel, a real drift episode and recovery, pause, break, extend, stop, the summary, a privacy scan, and zero network requests throughout
- [x] D14-C1 Independent review (APPROVE WITH CHANGES; 4 blocking items, all closed) and the day's records
- [x] D14-C2 Fix the two integration defects the scripted session found in `src/`: the unpublished drift phase (D-061) and the recovery deadlock (D-062)
- [x] D14-C3 Close the m7 stale-cache race the review found in the D-062 fix (D-064)
- [x] D14-C4 Harness defects the review found in `tests/e2e/study.mjs`, handed back to its author: the enginePing check's window, the attention-assertion claim, `idlePatchAlive`, the inert `idleThresholdSec` write, two self-comparisons, and the two AC-10 contexts with no positive control

## Carry-over
- Day 10: real lock check stays manual (no scripted way to lock the screen).
- Day 11: the classifier replaces `classifyPreliminary`; remove the `unclassified` reason code; consume `mixedUseFor()`.
- Day 12: the summary and timeline must not read as "you did nothing" when a user's own subject is a sensitive one (OBSERVATION_SPEC §9).
- ~~Day 14: wire `src/shell/adapters/inject.ts` into the SW with the overlay bundle; AC-10
  network-silence test.~~ **Moved to Day 16 (D-058)**, where the overlay the adapter injects
  actually lives; the roadmap's Day 14 row is the integration review. Day 14 makes AC-10 real
  for the service worker, the extension pages and the offscreen document; the content-script
  context stays uncovered until there is a content script.
- Before release: remove `not_implemented`; real safe-mode boot and browser-restart (J10) checks in Chrome.
- Day 13: move the hard-coded UI strings listed in `src/ui/shared/product.ts` into the bank. **Done
  for the panel's own copy; the manifest and `<title>` strings stay, because moving them needs
  `_locales/` and `__MSG_*__`, and `product.ts`'s TODO now says so.**
- Carried from Day 13: parse `min-height`/`min-width` out of `pages.css` and assert ≥ 24 px, the way
  the contrast test now parses the colour tokens. About ten lines, and it would make AC-30's second
  automated half real instead of an owner check (D-057).
- Carried from Day 13: give `session.start`'s refusal a `replace` option, so the conflict card stops
  needing the two-command exception written into PANEL_SPEC §1 (D-056).
- Carried from Day 13 (**D-055, blocking for any surface that shows remaining time during a break**):
  `endsAt` decays between publishes for `ON_BREAK` and must be fixed in the snapshot builder, not in
  a view.
- When a fixed typescript-eslint is ≥ 14 days old: upgrade (npm audit, dev-only).
- Owner: M20 (V7), M21 (UX-6), M22 (Chrome 120 approval) in `tests/manual/OWNER_CHECKS.md`.

## Backlog
See [FEATURE_REGISTRY.md](FEATURE_REGISTRY.md) and [30_DAY_ROADMAP.md](30_DAY_ROADMAP.md).
