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

## In progress (Day 16 — the Strict in-page overlay)
- [x] D16-A1 `docs/OVERLAY_SPEC.md` v1.0: what Day 03 already settled and is not being re-decided, when an overlay happens, the permission and its gesture, what the overlay renders and what it never does, AC-10 for the content-script context, and what the day cannot prove
- [x] D16-A2 **ADR-0009** — the deliverable ceiling becomes a set of channels, because after today the build can deliver levels 1 and 3 but not 2 (D-085)
- [x] D16-A3 **ADR-0010** — the user's quiet outlives the session; the hourly cap is derived from the records rather than stored (D-086, closing B-014)
- [x] D16-B1 ADR-0009 in the policy: `channels` replaces `maxLevel`, the clamp derives from the set, `ladderCapped` asks the set, and a non-contiguous ceiling becomes testable. The implementer read my brief's contradiction about cumulative rungs, implemented the reading that works, and said so (D-088)
- [x] D16-B2 The overlay itself: `src/content/overlay.ts`, the shell adapter, the SW wiring, the permission request on a real gesture, and the panel's refusal notice. Refused my §4 self-close sentence on three counts and was right (D-092); reported that its own integration was in the wrong place and why (D-093)
- [x] D16-B3 ADR-0010: the derived hourly cap and the persisted mute; then `ShowOverlay` as an effect, the two never-raised overlay notices, and the TTL self-dismissal (D-093, D-094, D-092). Found that ADR-0010 silently changed the cooldown's scope and that a sentence in a spec it could not edit had become false (D-090, D-091)
- [x] D16-B4 Extracting `src/shell/adapters/overlayLifecycle.ts`, because B3's TTL timer could not be unit tested at all while it lived in `sw.ts` — and that timer writes `dismissed` into a user's record
- [x] D16-C1 Independent review by an agent that implemented none of it. Found two S2 defects, one of them inside a fix I had made and reported closed the same day (D-098), and the missing e2e below (D-100)
- [x] D16-C2 The deliberate removal of the dead `currentCheckIn()` machinery (D-083). The implementer proved the replacement assertion I specified **cannot** be written, which turned out to mean the snapshot seeding was dead too (D-097)
- [x] D16-C3 The review's four actionable defects: the ladder notice's branch order, the refused response that destroyed the live nonce, the navigation race's missing outcome, and the silently-lost TTL alarm (B-015..B-018, D-098..D-102)
- [x] D16-C4 `tests/e2e/overlay.mjs` + an `e2e:overlay` script — **the day's acceptance evidence, which no unit test can stand in for**: §8.9's expando assertion (the one unmeasured assumption the whole nonce channel rests on), §8.4's synthetic click paired with a real trusted one, §8.6's AC-10 sweep with its positive control, §8.1's AC-05 sequence, the T9 navigation race, and the AC-24 clamp path

> **Why D16-C4 exists as its own row (D-100).** Day 15 had an explicit e2e *implementer* task
> (D15-B3). Day 16 did not: the same assertions were written into **D16-C1, the review task** —
> where rule 2 forbids the reviewer from producing them, and its brief forbade running `e2e:*`
> anyway. The reviewer found this by reading the board. It is D-084's failure in a new shape:
> acceptance criteria, like decisions implying `src/` work, must name the task that carries them.

- [x] D16-C5 the architect's owed re-run of the B-015…B-018 negative controls, on a tree nobody else was in — all four bite; evidence in `BUG_TRACKER.md`
- [x] D16-C6 **B-021 / ADR-0011** — the overlay's life follows the answer, not the delivery: `removeStale`'s guard loses `pending`, `answered(interventionId)` closes the other-surface hole at `createResponder`, and `lifecycle.test.ts:246` stops asserting the bug. Plus **B-022**, the undetermined-vs-missing overlay in `deliverableChannels()`, with the three session-start sentences that must not move
- [x] D16-C7 independent review of D16-C6 — **not its implementer** (rule 2)
- [x] D16-C8 re-run `e2e:overlay` against the fix. **AC-05 is not claimed until this is green**; the suite that found the defect is the evidence that it is gone

> **Both C7 and C8 are blocked, and not on the code.** The reviewer and the e2e author each hit a
> five-hour account usage limit mid-task and delivered nothing; their work so far is saved and both
> can be resumed. Day 16 therefore ends `IMPLEMENTED` and unit-green, **not** `TESTED`, **not**
> `DONE`, and **not merged** — rule 6 needs the review, and AC-05 needs the measurement that found
> the defect in the first place. Resume both before starting Day 17.
>
> **Resolved.** Both resumed and both delivered. The review found B-024 and would not sign off
> without it; the e2e proved B-021 fixed (10,026 ms, ended by the user) and found **B-028**, an S2
> the code review had just missed. Both fixed, both re-measured, and `e2e:overlay` finished
> **105/105, 6 skips, exit 0**. Day 16 is green.

> **Why the day did not end at D16-C4 (D-104).** The e2e came back red on two product defects, one
> of them S1: the overlay was being torn off the page 6–21 ms after it mounted, so the day's
> headline feature could not be answered by anybody. Unit tests could not have found it — one of
> them *asserted* it — and the day would have merged claiming AC-05 on the strength of 2,494
> passing tests. That is the entire argument for D-100's row existing, made in one run.

## Done (Day 15 — gentle alerts)
- [x] D15-A1 `docs/ALERT_SPEC.md` **v1.2**: the policy's shape, the named silence reasons and their fixed order, the ladder, the fatigue limits, the persist-before-deliver protocol, and what the day cannot prove (D-067..D-071). Amended twice by the people implementing it — v1.1 for D-072/D-073, v1.2 for D-078/D-080/D-082d and two statements of my own that were not true of the code
- [x] D15-B1 `src/core/policy/` — `decideAlert` and its unit tests: every silence reason, the check order, the cooldown floors, the 6/hour ceiling, quiet-hours downgrade. The implementer refused two rules in the spec and was right both times (D-072, D-073)
- [x] D15-B2 The reducer and shell wiring: `pending` written before delivery, the `confirm` input, the notification effect, the clamp notice, `intervention.respond` and `mute.set`, and the `mute-and-pause` command
- [x] D15-B3 `tests/e2e/alerts.mjs` — three real sessions in one Chrome: the persist-to-confirm window widened and the worker really killed, AC-04, AC-06 by a real sequence, the mute control, and both notification buttons clicked through the real listener for the first time (76/76, twice). Scoped in after the fact: I left `tests/e2e/**` out of B2's brief, which is why §7.5 had no owner
- [x] D15-C1 Independent review by an agent that implemented none of it — **one blocker** (D-080) and five defects, every one verified by me against the code before being accepted
- [x] D15-C2 The blocker and four honesty defects fixed: the uncounted survivor resetting every limit (D-080), the badge channel claimed on a refused notification, the mute shortened by an extension, the summary's silent "0 check-ins", and the denied-permission case the spec claimed to check and did not (D-082)
- [x] D15-C3 Two notification faults found by clicking the buttons in a browser: the inert second button removed (D-078), and a check-in that stopped being answerable after a worker restart (D-079)

## Done (Day 14 — integration review and the scripted study session)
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

## Day 17 — audio alerts (the level-2 sound)

Session A decided two things and found that a third had been decided on Day 2 and never written
down. See [AUDIO_SPEC.md](../docs/AUDIO_SPEC.md) v1.1 and
[ADR-0012](../docs/DECISIONS/ADR-0012-synthesised-tones.md).

- [x] D17-A1 read `FEASIBILITY.md` before designing. **This is the row that earned its place:** the
      v1.0 spec draft invented envelope parameters for a sound whose parameters M7 had already
      measured with the owner listening, and missed four requirements that were already written down
- [x] D17-A2 ADR-0012 — the tones are synthesised, not shipped. A ratification of what the Day 2
      spike already did, not a new idea
- [x] D17-A3 AUDIO_SPEC v1.1, rewritten against the measurements
- [x] D17-B1 the offscreen audio player: three tone recipes to SD-11's measured envelope (**≥ 0.5 s,
      short fade in/out, distinct rising pitches, ≥ 2 s apart when repeated**), one shared
      `AudioContext` per document, `prefs.sound.volume` on the envelope's peak gain
- [x] D17-B2 **the in-flight guard** — FEASIBILITY known gap 4 and item 10's recommendation, the one
      piece of this day known to be a defect before any code exists. A single in-flight promise,
      cleared when it settles so it survives Chrome's 30-second auto-close
- [x] D17-B3 `PlaySound` as an **effect with an outcome**, folded into the one `confirm` the way
      `ShowOverlay` is (D-093, D-088). **It must not be reconciled against state** — a sound is
      fire-and-forget and has no presence to reconcile, which is the whole of ADR-0011 read backwards
- [x] D17-B4 `"sound"` into the channel set, and the sample button wired to `label.playSample`
- [x] D17-B8 **D-119** — retire `ladderCapped`. After D-117 it has no call site in `src/`, because the
      gate reads `missing`, which is its question with the undetermined channels already subtracted —
      and doing that subtraction inside the gate rather than after it is what closes the one-step gap
      **B-024 actually lived in**
- [x] D17-B5 **extract `sw.ts`'s observation facts** so `undeterminedChannels()` can be tested, which
      also settles B-019 and is the only way B-024's fix gets evidence (D-110)
- [x] D17-B6 **D-114/D-115** — `sound_disabled` added, `alert_channel_unavailable` **retired**, and
      `ladderNotice` restated on "the sentence names the highest rung the user has given up". Raised by
      the implementer, which found that Day 17 turns a true-but-useless sentence into a **false** one
- [x] D17-B7 **D-117** — `ladderCapped` becomes "is any rung of this mode's ladder undeliverable",
      the same fact the selection already uses. The D-109 fix proper: found because the implementer
      wrote the sound-off test at session start, watched it fail, and reported the failure as the
      product's rather than the test's. **Gentle must stay silent** (D-102 is my own earlier error of
      claiming otherwise), and `undeterminedChannels()`'s subtraction must stay intact or B-024 comes
      back from the other side
- [x] D17-C4 **D-116** — the two e2e suites whose contracts Day 17 replaces: `overlay.mjs`'s sixth
      named skip becomes a real check (no ladder notice at all once the sound exists, exactly as D-113
      predicted), and `alerts.mjs`'s level-2 assertions, written around a rung 2 that always clamped.
      **The fixtures need the sound preference set, not just the code renamed** — after D-114 the
      session-start path only reaches `sound_disabled` when `prefs.sound.enabled` is false. Same trap
      the unit suites had, reported by the implementer that had just fixed it there
- [ ] D17-B9 **B-019** — did *not* fall out of B5 for free, and the implementer said so plainly
      rather than claiming it. The `permissions.onRemoved` handler stays in `sw.ts` because it owns
      the engine and the preference write, so it is still unreachable from a test. What the
      extraction bought is that its decision is now two named accessors, so moving the decision (not
      the write) would be small and tested. Where the boundary goes is a design call, not an
      implementer's to make unasked — **Day 18**
- [x] D17-C1 independent review — **not the implementer** (rule 2)
- [x] D17-C2 unit tests, and the e2e: `e2e:overlay`'s sixth skip becomes a real check, because a
      build with a sound has no hole at rung 2 (D-113); plus `e2e:alerts`' level-2 clamp assertions,
      which change meaning the moment the clamp stops happening
- [ ] D17-C3 owner checks: **re-test M7 run 1's unexplained first-beep miss** (SD-11 assigns this to
      this day), and whether the sound is gentle enough at the default volume. **Redesigned after the
      implementer showed the check as first written could not answer its own question** — M7 run 2
      varied duration, fade, pitch and gap at once, so two experiments now vary one thing each and
      record *which position* in the run was missed, not how many (AUDIO_SPEC §6)
- [x] D17-C5 **brought forward by the independent review (D-131), and it was the *enable toggle* — which this row never named — that mattered.** The tone selector and volume slider. `prefs.sound.tone` and `prefs.sound.volume` have
      existed since Day 03 and are reachable from **no UI** — a gap that predates today but which the
      new sample button makes visible: the user can hear the chime and has no way to choose the bell
- [x] D17-C6 **D-134** — the coverage gate now measures the options page. `perFile: 80` cannot protect
      a file absent from `include`, and `src/ui/options/**` was absent, so `Overlay.tsx` has been
      unmeasured since Day 16. Both files measured before the gate changed (88.88 % and 98.36 %),
      because adding one below the threshold would have put a red `npm run ci` on `main`
- [ ] D17-C7 → **Day 18**: `Sound.tsx`'s tests now sit in two directories — `tests/unit/audio/options.test.tsx`
      from Session B and `tests/unit/ui/sound.test.tsx` from Session C. Both are live and two of the
      day's negative controls surfaced failures in the older one. The UI implementer judged
      consolidation above its scope, which was right; it is a tidy, not an end-of-day change (D-135)

> **What Day 17 dissolves rather than patches.** `"sound"` has been absent from every shipped channel
> set since Day 03, and that single fact is behind three Day 16 defects: B-015 (the ladder notice
> naming the sound in every build, because no build had one, which made D-096 inert the day it was
> ruled), B-022/D-105 and D-109 (`ladderCapped` conflating "the top rung is unreachable" with "some
> rung is unreachable" — with the overlay working, Strict's ladder has a **hole at rung 2**, not a
> cap). Once level 2 is deliverable the hole closes, the session-start site falls silent of its own
> accord, and `overlay_disabled` becomes reachable **by design** instead of by the accident of a
> missing sound. D-109 ruled that this is the right order and that patching `ladderCapped` first
> would be the wrong one.

## Backlog
See [FEATURE_REGISTRY.md](FEATURE_REGISTRY.md) and [30_DAY_ROADMAP.md](30_DAY_ROADMAP.md).
