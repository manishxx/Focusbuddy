# Day 15 — Session C (test, review, records)

## The day's shape, honestly
Session B shipped a feature that passed everything, and then two more pairs of eyes found a
**blocker** and nine defects in it. Nothing was wrong with the implementers' work; what was wrong
was the spec they implemented, which I wrote. Every item below traces back to a sentence of mine
that was not true of the code — and in two cases, to a test I asked for that proved the opposite of
what it claimed.

## Verification I ran myself
- `npm run ci` **exit 0** before the fix round: 76 files, 2,266 tests, 98.94 % lines, both manifest
  checks, both secret scans.
- Six e2e suites, my own runs, all exit 0: **alerts 76/76** (4 named skips), **study 64/64**,
  **session 45/45**, **observation 39/39**, **attention 28/28**, smoke clean. This also settled the
  one thing the reviewer flagged as unverifiable: it counted 65 `check(` call sites against a
  claimed 76 and correctly refused to confirm the total without running it. The dynamic counter
  accounts for the difference.
- After the fix round: `npm run typecheck` exit 0, `npx vitest run` **77 files / 2,282 tests**.
- **My own probe and negative control on the S1**, because the counters are not the point. Drift to
  DRIFTED through real observations, let the real policy decide a check-in, stamp it the way the
  shell does, restart, then ask `decideAlert` what happens next. Fixed: `cooldown`. Reverted:
  `deliver` — the second interruption, reproduced. The probe was deleted; its first version was
  wrong (I hand-built the drift state and got `not_drifted`), which is its own small lesson about
  guessing at shapes instead of driving the real reducer.

## The blocker (D-080)
A check-in the user really saw could reset every fatigue limit. If the worker died between Chrome
being asked for the notification and the `confirm` landing, startup dropped the survivor uncounted,
leaving the cooldown, both caps and the episode's repeat count at zero — so the next tick
interrupted the user again within thirty seconds, and the cycle left no trace.

Three things about it are worth keeping:
1. **`pending.attemptedAt` had been in the type and the validator since Day 07 and nothing had ever
   written or read it.** The fix was to start using a field the data model already had.
2. **My §1.5 said "nothing is delivered twice".** The code satisfied that reading exactly — the same
   check-in was never re-shown — while a person could still be interrupted twice. The rule was
   about the message; it should always have been about the person. v1.2 says so.
3. **The e2e written to prove the restart rule was running the double-interruption sequence and
   treating the second delivery as its pass condition.** That is the fourth instance this week of a
   rule that is true, tested, and does not cover the case it exists for (D-061, D-072, D-075), and
   it is the first one that was *inside the test*.

## What the reviewer did that I want repeated
It ran the suite itself rather than quoting my figure, corrected it (2,266, not the ~2,290 I told
it), named what it could not verify instead of guessing, and said plainly where it checked something
and found nothing — the hour-boundary question, and privacy, each with the method written down. It
also credited what was good, which made the blocker easier to accept rather than harder.

## The two tests it dismantled
One claimed to prove "the shell wires the real policy" and proved nothing: the explicit argument was
a no-op override with the identical default, it drifted once so there was no second alert and the
clamp was never asserted, and both its assertions held for Gentle, Adaptive and any level-1 stub.
The other optional-chained twice off `.at(-1)`, so it passed when the restarted worker published
nothing at all — demonstrated directly, by emptying the list and watching the old line pass.

## Deferred by decision, not by oversight
`session.start` rebuilds `policy` from scratch, so stop-and-restart clears the hourly cap **and the
user's mute**. The hourly cap is a limit about the hour and the mute is the user's own choice;
neither belongs to a session. The fix needs a persisted cross-session field — a data-model approval
gate — so it is B-014, dated, with my name on it, for Day 16. Also left undone and reported rather
than bolted on: a pause moves the session's end too, so a mute pinned before a pause loses its tail
after resuming. Same shape as the extension bug, wider blast radius, its own pass.

## A correction to my own evidence, checked after the fact
Both the e2e's author and I cited *"`This is relevant` is still in a freshly built `dist/sw.js`"* as
proof that D-078 had not been implemented. It was true at the time, but it is **not** a test of
D-078, and it is still true now that D-078 has landed. `src/core/messages/index.ts` imports
`messages.json` wholesale, so the entire bank ships in every bundle that touches it, the service
worker included — and `action.relevant` has to stay in the bank regardless, because the panel
renders the greyed-out action from the same string. The decisive evidence was always
`ALERT_BUTTON_KEYS`, which really did still carry `"action.relevant"`. The conclusion was right and
one of the three reasons given for it was not, which is worth writing down in a log whose whole
subject is claims that look true and are not.

The real end-to-end proof of D-078 is the alerts suite asserting the buttons on the notification
Chrome was actually handed, and the unit control that fails three tests when the key is restored.
