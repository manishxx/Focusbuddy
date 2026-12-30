# Day 14 — Session C (test, review, records)

The day's shape was not the one I planned. Session A wrote a spec for a test that would prove the
seams hold; the test found that two of them did not, and most of Session C went on fixing `src/`.

## The two defects the scripted session found

**D-061 — a drift the user could not see.** The engine reached `DRIFTED` with `accumulatedMs 85787`
while the published `ui.snapshot` still said `on_task` and the panel still read "On task".
`buildSnapshot`, `statusOf` and the panel were all correct; the publish was missing. `observation()`
and `tick()` emitted segment and drift effects and `presentation(...)` and never `PublishSnapshot`,
so `drift_pending`, `drifted`, `recovering`, `excluded` and `unsure` could not reach a user who was
only browsing.

**D-062 — the recovery notification deadlocked the engine's queue.** After a recovery, every command
from the panel went unanswered for the life of the worker, while the worker itself answered direct
CDP evaluation. `ShowRecovery` → the title gate → `observeContext()` → `readPrefs` → `engine.run`
re-enters the `serial` tail the effect is already executing inside. An S1, and in the ordinary case:
a recovery, notifications not private, no next-step note, a cache older than 30 s.

I verified both by reading the paths and then reproducing them, not from the report. The second has
a second symptom that says more than the hang: `chrome.notifications` never held `fb.recovery.<id>`,
because the hang is in front of `deps.show`. **The gentle nudge that is the product's whole purpose
had never once fired.** Thirteen days of green tests, and the one thing the user is here for was
dead — because no test had ever run a recovery in a real browser.

## What the suite caught me doing

My first fix for D-061 published on every observation and every tick. Three existing assertions
failed, all of them saying that an input which changes nothing writes nothing. They are right, that
invariant is worth keeping, and I had traded it away for a one-line fix without noticing. The publish
is now conditional on the drift evaluation having moved the state, and unconditional only on the
context-change path, which is the one that can move `current.class`. One test did have to change —
a context change now emits three effects, not two — and that change is the fix, so I widened the
assertion and said why in the test.

## The independent review (APPROVE WITH CHANGES)

A third agent, neither implementer and not me, since I wrote both fixes. It reproduced all three
claims through the real engine rather than reading my comments, and it measured the things I had
asserted: 60 alternating context changes produce 59 snapshot writes, all genuine status flips, and
60 ticks produce **one**, the rest absorbed by the content dedupe. Four blocking items, all closed:

- **Three decision ids cited in shipping code did not exist in the log.** True, and my own doing: I
  had held the decision-log write back so the reviewer would not audit a file I was editing, which
  left `sw.ts:165` pointing at a D-062 that nobody could look up. D-061 to D-064 are now written.
- **D-062's only tripwire missed its window in all four runs.** The `enginePing` check only
  exercises the deadlock if the observe-context cache is cold when `ShowRecovery` runs, and the
  recovery completed ~26 s after the warming tab activate, inside the 30 s TTL. So restoring
  `engine.run` would have left the suite green. Handed back to the harness's author with the fix:
  `recoveryThresholdSec` is legal to 120, so put the recovery past the TTL and assert the gap.
- **The D-062 fix re-opened an m7 race** the engine queue had been preventing: a prefs read in
  flight across a write cached the pre-write value for a further TTL. Latent until the Day 20
  settings page, fixed now, with a negative control (D-064).
- **F-024 was still `NOT_STARTED`** while D-058 and INTEGRATION_SPEC both said the registry had been
  told the honest thing. It had not been. Now `TESTED`, with the uncovered context named in the row.

And one correction I am glad to have had. **Both my D-061 comments said the drift "reached the badge
and never the panel".** It reached neither: `present.ts` badges `"ON"` for every ACTIVE session and
has no drift branch at all. The reviewer measured it — one distinct badge call across a whole
episode — rather than taking my word. I had written a plausible sentence about a mechanism I had not
read. The comments, the test's header and the decision row now say what is true, which is worse than
what I claimed and makes the fix more necessary, not less.

## Records corrected

`ARCHITECTURE.md:182` still carried the `endsAt` formula D-055 falsified; `PANEL_SPEC.md` still
described the ON_BREAK defect as unrepairable; `sw.ts` and `inject.ts` still called the overlay Day
14 after D-058 moved it to Day 16. The bug tracker still read "No bugs yet (no code exists)" on day
fourteen — five real defects now have rows, B-003 among them as the first S1 of the project.
