# Day 12 — Session C (test, independent review, docs)

## Independent review
Reviewer: `opus` subagent (exact version unknown), which did not write the code. Verdict **APPROVE
WITH CHANGES** — 1 Critical, 4 Major, 4 Minor, two surviving mutants and three tests it judged
restatements. It refused to take the implementer's 23-mutation table and wrote its own 28, finding
two the first table missed.

**It could not break the evaluator.** A differential fuzz against its own independent
re-implementation of §2/§3 agreed with the reducer over 400 random event orders, and a model-free
lower bound — N episodes need N × 90 s of ACTIVE_INPUT irrelevant time, N recoveries need N × 20 s of
relevant time — held over 600 more including pauses, breaks and attention changes. No episode could
be manufactured out of an undistracted user, and no real drift could be lost. That is the part of the
day I most wanted attacked, and it survived.

## The Critical, which I verified twice myself
The recovery acknowledgement guarded its one live title read with a **host comparison**. Exclusion in
this product is not host-scoped. My first probe confirmed the reviewer's claim on an allowed host:
`/search?q=divorce+lawyer` excludes on `query_term`, `/login` and `/account/bank-details` on `path`.
A sensitive search typed into an allowed site's own search box could have been quoted back in an OS
notification, which keeps it.

I made it an **approval gate** rather than a patch (AGENTS.md rule 5):
`docs/DECISIONS/ADR-0008-live-title-read.md`. The title now passes the same `observe()` and
classifier path every other page passes; the host check is demoted to a pre-filter; no second
exclusion implementation may be written, because two implementations of a privacy rule is how D-031
happened and how this happened again. The ADR binds any future runtime title read.

After the fix I probed the gate again with **the most hostile classifier possible — one that calls
everything RELEVANT** — so that only exclusion could stop a sensitive title. All four excluded
same-host pages were dropped and the clean page was still named. That is my own evidence, not a
mutation count I was handed.

## What else the review changed
- The summary credited **110 focused minutes to a 60-minute session** when a row never closed. Rows
  are now clamped against the next row *and* the next pause.
- A recovery could be announced **into an absence** (the 60 s idle back-dating lets a settle complete
  one at a moment the product knows the user is gone) and **onto the pause button**.
- **My own §6.1 rule abandoned the user it protects**: an hour of 10 minutes' excluded input and 50
  idle rendered "About 0 min was on task". It now measures attended time, and zero focused minutes
  with anything excluded is sufficient alone.
- The lint caught sentences someone wrote the cruelty into, not ones that become cruel when a number
  is zero. It now lints every string in **four renderings**, including every placeholder as zero —
  which immediately caught `summary.time`, a string already in the bank.

## Verification I ran on the final tree
| Command | Result |
|---|---|
| `npm run ci` | exit 0 — 63 files, **1,950 tests**, lines 99.15 % (3,177/3,204), message bank 193 strings, self-test 50/50 bad caught |
| four e2e suites | recorded in the Day 12 daily log |
| my own gate probe | four excluded same-host pages dropped against an all-RELEVANT classifier |

## Outcome
F-008 (drift detection) and F-017 (session summary) move to REVIEWED. Owner check M25 gained the
same-host case. Three implementer deviations upheld as D-049, one of which corrected a ruling of mine.
