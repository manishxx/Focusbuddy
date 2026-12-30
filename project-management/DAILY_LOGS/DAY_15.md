# Day 15 — gentle alerts

The product can now decide that you have drifted, decide whether interrupting you is worth it, and
interrupt you once, gently, in a way you can answer. Thirteen days of noticing drift and doing
nothing about it end here.

## What shipped
- `src/core/policy/` — `decideAlert`: eight named silence reasons in a fixed order, the Gentle /
  Strict / Adaptive ladder, cooldown floors enforced in core rather than trusted to the validator,
  a hard ceiling of six interruptions an hour, and quiet hours that downgrade rather than silence.
- The wiring: `pending` persisted before Chrome is asked, the outcome returning as its own input,
  the notification with its action, the clamp notice, `intervention.respond`, `mute.set` and the
  mute-and-pause shortcut, the panel's check-in card, and a summary that finally counts check-ins.
- `tests/e2e/alerts.mjs` — three real sessions in one Chrome with a real clock, a real worker kill
  inside the persist-to-deliver window, and the first clicks these notification buttons have ever
  received in a browser.

## Verification, all run by me
- `npm run ci` **exit 0**: 77 files, **2,290 unit tests**, 98.95 % lines, both manifest checks, both
  secret scans.
- `e2e:alerts` **81/81, 0 failures, 4 named skips, exit 0, twice.**
- `e2e:study` 64/64 · `e2e:session` 45/45 · `e2e:observation` 39/39 · `e2e:attention` 28/28 ·
  `e2e:smoke` clean — all exit 0.
- My own probe and reverted control on the S1, asserting the user-facing guarantee rather than the
  counters: with the fix the next check-in waits on the cooldown, without it a second one is
  delivered.

## What the day actually was
Session B shipped a feature that passed everything. Then two more pairs of eyes found a **blocker**
and nine defects in it, and almost every one traced back to a sentence I had written.

**The blocker.** A check-in the user really saw could reset every fatigue limit. If the worker died
between Chrome being asked for the notification and the confirmation landing, startup dropped the
survivor uncounted — cooldown, both caps and the episode's repeat count all back to zero — and the
next tick interrupted the same person thirty seconds later, leaving no trace. The field needed to
tell "we asked Chrome" from "we never got there" had been sitting in the data model since Day 07,
unwritten and unread. My §1.5 said *nothing is delivered twice*; the code honoured that exactly
while a person could still be interrupted twice. The rule was about the message when it should have
been about the person.

**The e2e written to prove that rule was running the double-interruption sequence and treating the
second interruption as its pass condition.** That is the sharpest version of the lesson this project
keeps relearning: a test can assert the wrong thing with total confidence.

**And I did the same thing in the ledger.** I ruled two fixes, wrote them into the spec and the
decision log, opened bugs for them, marked both FIXED — and never put either in an implementer's
brief. The e2e's author caught it by checking `src/` before obeying an instruction to narrow an
assertion, and refused, because a red suite asserting a contract the product does not hold is the
one thing that file must never be. A ruling is not a change, and a record of a fix is not a fix
(D-084).

## Every agent on this day found a fault in my work, and every one of them was right
B1 refused to wire a rule that could never fire and showed me why. B2 answered an objection I was
drafting by having already solved it at a better boundary. The e2e author corrected my §7.5, both
notification buttons, and two instructions in the brief I sent to fix them. The reviewer found the
S1 and dismantled two tests that would pass against a broken product. The fix implementer corrected
the mechanism in my own ruling (the notification id names the session, not the intervention) and
refused the resolution rule I floated, with a counter-example: a repeat *replaces* the notification,
so "latest unanswered" would record a press against a check-in the user is not looking at.

That is what the structure is for. None of it works if the architect's word is the thing being
protected.

## Open, by decision
- **B-014** — `session.start` clears the hourly cap and the user's mute. The cap is a limit about the
  hour and the mute is the user's own choice; neither belongs to a session. The fix needs a
  persisted cross-session field, which is a data-model approval gate: Day 16.
- A pause also moves the session's end, so a mute pinned before a pause loses its tail after
  resuming. Same shape as the extension bug, wider blast radius, its own pass.
- `currentCheckIn()` and the snapshot-seeding behind it are now dead code (D-083), left in the tree
  for a deliberate removal rather than a silent one.
- Owner checks: `Alt+Shift+M`, a real notification-button click, a real OS Focus/DND suppression.
