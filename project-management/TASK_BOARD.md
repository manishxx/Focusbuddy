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

## Waiting on owner (none block Day 10)
- [ ] Remaining manual checks: M2, M4, M5, M8, M11, M13, M16–M19, and M7 with system volume muted. Needs macOS notifications for Chrome turned on
- [ ] Android device available? (PRD OQ-5). Needed before Day 22
- [ ] Approve downloading Chrome for Testing 120 (M22; the Day 05 check was skipped without it)
- [ ] M20 (V7 focus), M21 (toolbar colours) and **M23 (AC-21 in a private window)** in `tests/manual/OWNER_CHECKS.md`

## Next (Day 10 — idle and attention)
- [ ] D10-A1 Attention design detail: `chrome.idle` integration, the attention input the resolver's `focusChanged(false)` has nowhere to send, the 2 s debounce (ARCH §13 V7), what pauses the drift accumulator (FR-M3, AC-19)
- [ ] D10-B1 Idle/focus adapter + reducer attention handling; `BROWSER_UNFOCUSED` reachable; segment `attention` follows it
- [ ] D10-C1 Deterministic idle e2e (15 s threshold) covering the Day 07 restart test's idle case; AC-19; independent review

## Carry-over
- Day 10: real lock check stays manual (no scripted way to lock the screen).
- Day 11: the classifier replaces `classifyPreliminary`; remove the `unclassified` reason code; consume `mixedUseFor()`.
- Day 12: the summary and timeline must not read as "you did nothing" when a user's own subject is a sensitive one (OBSERVATION_SPEC §9).
- Day 14: wire `src/shell/adapters/inject.ts` into the SW with the overlay bundle; AC-10 network-silence test.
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
