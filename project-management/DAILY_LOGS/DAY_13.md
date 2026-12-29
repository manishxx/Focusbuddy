# Day 13 — The side panel

Ran 2026-12-29, Sessions A → C. The project's first user-facing surface.

## What was built
A panel that reads the session and never invents it. Every value comes from `ui.snapshot` or a
command reply; nothing is derived, cached or optimistically rendered.

- Empty state → confirm form → active, paused, break, "Continue your session?", and the two views
  nobody writes until they have to: *loading* and *I cannot read your session*, which are different
  sentences from *you have no session*.
- Whole-minute time, rounded up so "1 min" shows until the time is really up, re-rendered at the
  minute boundary and never on a one-second tick.
- Inline editing of the goal and the next step, the break and add-time choosers, and one inline
  confirm before ending a session.
- The status line, with the announcement rule: a hidden `role="status"` region carries the words for
  the four statuses UX §4 marks announced, and stays empty for the rest — so a screen-reader user
  hears a check-in and a return, and never hears a guess.
- 23 new bank strings, a shared stylesheet meeting WCAG 2.2 AA, and seven UI test suites.

Controls for commands the engine answers `not_implemented` render with `aria-disabled`, in the tab
order, carrying their reason. They do not pretend to work.

## The Critical
"End it and start this one" sent `session.stop`, then `session.start`, with no failure handling and
no reset of the view. A refused start left **the user's session over, no new session, and nothing
changed on screen** — the panel asserting something false about the session behind the only
irreversible control the day ships. The card now clears either way, and a refusal hands the draft
back intact with a line saying the earlier session ended and this one did not start.

## Three things I got wrong, and who caught them
- **The announcement set.** My spec said the live region carries every status except `unsure`, which
  would announce "On task" on every tab change — the opposite of U2. *The implementer refused it and
  implemented UX §4's table instead.*
- **The clock.** I specified flooring; the shell rounds up, so the panel and the toolbar tooltip
  would have disagreed by a minute on the same session and the panel would have read "0 min left"
  for the last 59 seconds of a live one. Fixed by moving the one rule into core.
- **An acceptance criterion that asserted nothing.** §7 said contrast and target sizes "are checked
  by axe". Under jsdom `color-contrast` can only return *incomplete* and `target-size` passes on a
  4 px button. *The reviewer proved it by running axe against a deliberate 1.07:1 pair.* Contrast is
  now a deterministic test over the stylesheet's tokens; un-discarding `incomplete` immediately
  caught a real 2.5.3 label mismatch.

And one that had stood since Day 03: API_CONTRACTS said `UiSnapshot.endsAt` is "frozen while
PAUSED". It is not — a pause republishes nothing, so a panel left open across a ten-minute pause
showed "15 min left" on a session frozen at 25. The implementer found it by rendering the panel
against a moving clock. `ON_BREAK` has the same defect and no way to repair it from the snapshot;
recorded as D-055 for whichever day first shows remaining time during a break.

## The benchmark that was failing for nobody's reason
`npm run ci` would not go green, and not because of Day 13: the classifier benchmark asserted
absolute millisecond ceilings under a comment claiming they were immune to a loaded machine. They
were not. I reproduced the failure on the clean Day 12 tree at load average 4.7 — the same tree whose
CI run I reported as green on Day 12, which had been passing by luck of scheduling. Budgets are now
relative to a calibration measured in the same process. My first set of ceilings was still wrong,
because the calibration cancels machine speed but not v8's coverage instrumentation, and I had
derived them from uninstrumented runs; the second set comes from runs under `--coverage`, which is
how CI runs it (D-053).

## Verification (every figure from a command the architect ran)
- `npm run ci` exit 0, twice — 70 files, **2,094 tests**, lines 99.22 % (3,568/3,596); 218 bank
  strings; both secret scans and both manifest checks PASS. The per-file 80 % threshold is on lines
  only, not branches.
- `e2e:smoke` exit 0 (the panel boots in Chrome 159 with no CSP violation and no network request) ·
  `e2e:session` 45/45 · `e2e:observation` 39/39 · `e2e:attention` 28/28.
- Eleven throwaway probes of my own, written and deleted: the panel does not count down through a
  pause, does not decay when opened mid-pause, falls exactly once a minute, never shows a negative,
  clears when the session ends; and the Critical's repair, the live region's node identity and the
  not-yet control's reachability all behave as ordered. Twice my probe was the thing that was wrong.

## Not this day
No intervention card (nothing creates an intervention until Day 15), no summary screen (Days 20–21),
no settings or onboarding (Day 20), no progress bar (the snapshot cannot express an extended session,
so the bar ran backwards after "Add 15 minutes" — removed rather than left as a visual-only lie),
and no live page title in the recovery card (OQ-9: the snapshot carries no titles, and a channel for
that one line needs its own approval gate).
