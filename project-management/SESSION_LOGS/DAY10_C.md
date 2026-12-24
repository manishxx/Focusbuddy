# Day 10 — Session C (test, independent review, docs)

## Independent review
Reviewer: `opus` subagent (exact version unknown), which did not write the code. Verdict
**APPROVE WITH CHANGES** — 2 Critical, 5 Major, 4 Minor, plus five named tests that certified the
defects. It ran CI and all four e2e suites itself, wrote its own probes (including a 400-trial fuzz
of random event orders that found no counterexample) and deleted them, and it said plainly what it
could not check: `LOCKED` in reality, a `WINDOW_ID_NONE` flap, a real idle transition with a session
running, incognito, and Day 12's consumption of `Segment.attention`.

Findings and my rulings are D-036. Everything was accepted; nothing was waved through. Two of the
rulings were mine rather than the reviewer's — the `absentSince` design for M2 and the gate split
for M3 — and I asked the implementer to say if either was wrong. It said both were right and added
that M2 was worse than stated: *any* severity change during an absence restarted the clock, so a
flapping idle/locked screen could defer the pause indefinitely.

## The fact I had recorded wrong
I re-probed ARCHITECTURE §13 V9 myself rather than take either agent's word for it: a throwaway
extension registering a listener at SW evaluation, Chrome headless, fresh profile. Result —
`onStateChanged` fires once, `{state: "idle", at 1,006 ms}`, then nothing for 40 s; `queryState`
answers `idle` at launch and at every threshold throughout. The reviewer was right and I was wrong;
V9 now records the measurement and cites both probes.

## My own probing of the code
Adversarial event orders through the real reducer: a session started on an idle machine, `locked`
over an unfocused window, an `active` idle signal while still unfocused, an event dated before the
session start, the auto-pause boundary, and the pause close. All behaved. One suspicion —
a back-dated `idle` not moving `attentionSince` backwards — I dismissed with a reason (Chrome cannot
emit that order, because a focus change is input); the reviewer then found the reachable version of
the same divergence, which is N2 and is now fixed. Probe file deleted.

## Verification I ran after the fix round
| Command | Result |
|---|---|
| `npm run ci` | exit 0 — 49 files, 1,593 tests, lines 99.08 % (2,802/2,828), manifest PASS, secret scans PASS |
| `npm run e2e:attention` | exit 0, 28/28, two skip notes |
| `npm run e2e:observation` | exit 0, 37/37 (one check now conditional, D-037) |
| `npm run e2e:session` | exit 0, 44/44 |
| `npm run e2e:smoke` | exit 0 |

The implementer also proved each fix fails against the pre-change code, reverting one hunk at a time
and restoring after each, and reported that its own first property test was worthless twice over
(it compared the wrong quantity, and its generator's low bits never produced a `startup` input at
all). I take that kind of self-report as the main evidence that the test suite is worth something.

## Outcome
Day 10 code and docs complete. F-004 and F-027 move to REVIEWED. Owner checks M20, M22, M23 and M24
remain open; M22 still needs the owner's explicit yes to download Chrome for Testing 120 and has not
been taken as granted.
