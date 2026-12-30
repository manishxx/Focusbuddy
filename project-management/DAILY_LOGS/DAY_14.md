# Day 14 — Integration: the first time the product was run end to end

Ran 2026-12-29, Sessions A → C. The day was planned as a review and became a repair.

## What was built
`tests/e2e/study.mjs`: one Chrome, one real session, the real clock, fourteen steps — open the
panel, parse a sentence, start the session, sit on the relevant tab, drift to an irrelevant one past
the floor, come back and recover, pause, resume, break, end the break, extend, stop, read the stored
summary, scan every store for leaked titles and paths, and watch the network the whole way through.
Every command goes through `chrome.runtime.sendMessage` from a real loaded `sidepanel.html`, so the
router's sender validation sees a real sender; wherever the spec says "what the panel shows", the
rendered DOM is read and compared against the message bank, never against hardcoded words.

Thirteen days of unit tests said the seams held. The first run said two of them did not.

## The two defects
**A drift the user could not see** (B-002, D-061). The engine reached `DRIFTED` with 85.8 seconds
accumulated while `ui.snapshot` still said `on_task` and the panel still read "On task". The builder,
the status function and the panel were all correct; `observation()` and `tick()` simply never
emitted `PublishSnapshot`. Nothing reached the badge either — `present.ts` has no drift branch — so a
drift changed nothing visible anywhere in the product.

**The recovery notification deadlocked the engine** (B-003, the project's first S1, D-062). After a
recovery, every command from the panel went unanswered for the life of the worker, while the worker
itself still answered direct evaluation. The `ShowRecovery` title gate reads the observe context,
which reads preferences, which re-entered the serial queue the effect was already executing inside.
A read waiting on the job that called it.

The second has a symptom that says more than the hang: `chrome.notifications` never held the
recovery notification, because the hang sits in front of the call that shows it. **The gentle nudge
this product exists to deliver had never once fired.** No test had ever run a recovery in a browser.

## What the review found in the fixes
A third agent, neither implementer and not the architect who wrote the fixes, reproduced all three
claims through the real engine and measured what had been asserted — 60 context changes give 59
snapshot writes, 60 ticks give one. Four blocking items, all closed:

- Three decision ids were cited in shipping code and did not exist in the log. The architect's own
  doing, from holding the write back so the reviewer would not audit a file mid-edit.
- **The D-062 regression guard was passing for the wrong reason in every run.** It only exercises
  the deadlock when the observe-context cache is cold, and the recovery kept completing ~26 s after
  the activate that warmed it, inside the 30 s TTL. Restoring the broken line would have left the
  suite green. The recovery floor is now 45 s, past the TTL, and the window is measured and asserted:
  the notification is **still absent at 55.2 s**, a genuine cache miss.
- The D-062 fix re-opened an m7 race the queue had been quietly preventing (B-005, D-064).
- F-024 still read `NOT_STARTED` while two documents said the registry had been told the truth.

And one plain correction: both of the architect's comments said the drift "reached the badge and
never the panel". It reached neither. A plausible sentence about a mechanism he had not read.

## The spec was wrong too
Steps 7 and 9 compared a snapshot with itself: publishing happens only when content changes, a frozen
clock changes nothing, so both reads returned the same stored object — and the broken value would
have been equal to itself too. They now force a republish with a no-op command and assert the
published `endsAt` across it, with the command's reply part of the assertion. Verified by reverting
`endsAt()`: step 9 was the only one of 64 checks to fail (D-065).

## Where it stands
`npm run ci` exit 0: 70 files, 2,112 tests, 99.22 % lines. `e2e:study` 64/64 with no skips, twice.
The four older suites green. AC-10 holds for five contexts, each with its own positive control, and
**not** for the content-script context, because no content script exists yet — F-024 is `TESTED`,
not `DONE`, and the registry says so rather than hiding it.
