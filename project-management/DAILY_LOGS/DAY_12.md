# Day 12 — Drift evaluator and session summary

Ran 2026-12-25, Sessions A → C.

## What was built
The part that decides what to make of a *run* of pages, and what the session is told about itself at
the end.

- Hysteresis with the freeze-don't-reset accumulator: only ACTIVE_INPUT LIKELY_IRRELEVANT time
  counts toward the 90 s threshold, and UNCERTAIN, EXCLUDED, placeholder titles, idle, locked and an
  unfocused window each *pause* it rather than feeding or resetting it.
- Drift episodes, with a relapse keeping the same episode: coming back for ten seconds and leaving
  again is one drift, not two.
- Recovery after 20 s of continuous relevant work, with its text assembled in the shell from the
  next-step note, then the page you came back to, then your objective.
- The real summary, built from segments: focused, drift, uncertain, excluded and idle minutes, the
  top relevant hosts, and the episode and recovery counts.
- The ENDING close that did not exist, so a session's final stretch is in its own summary.
- The §6.1 wording and its lint, so no later day can tell a user they did nothing.

**Nothing is fired.** Day 12 notices drift; the intervention policy is Day 15.

## Decisions
D-044 (the machine and the accumulator), D-045 (the summary may never say the user did nothing),
D-046 (fifteen implementer resolutions, including a privacy rule it added unasked), D-047 (a Day 10
test caught a Day 12 bug), D-048 (the review's nine items, and ADR-0008), D-049 (three implementer
deviations, one correcting a ruling of mine).

## The approval gate
`docs/DECISIONS/ADR-0008-live-title-read.md`. The recovery acknowledgement is the one place in the
product that reads a tab title at runtime. It was guarded by a **host comparison**, and exclusion here
is not host-scoped: on an allowed host, `/search?q=divorce+lawyer` excludes on `query_term`, `/login`
and `/account/bank-details` on `path`. A sensitive search typed into an allowed site's own search box
could have been read back in an OS notification, which keeps it.

The title now passes the same `observe()` and classifier path every other page passes; the host check
is a pre-filter, not the test; and no second exclusion implementation may be written, because two
implementations of a privacy rule is how D-031 happened and how this happened again. I verified the
fix with the most hostile classifier possible — one that calls everything RELEVANT — so only
exclusion could stop a sensitive title: all four excluded same-host pages were dropped, the clean page
was still named.

## What the review found besides
The summary credited **110 focused minutes to a 60-minute session** when a row never closed. A
recovery could be announced **into an absence** and **onto the pause button**. My own §6.1 rule
**abandoned the user it protects** — an hour of 10 minutes' excluded input and 50 idle rendered "About
0 min was on task". And the lint caught sentences someone wrote the cruelty into but not ones that
become cruel when a number is zero, which is the whole failure mode; it now lints every string in four
renderings, including every placeholder as zero, which immediately caught a string already in the bank.

What it could not do was break the evaluator: a differential fuzz against its own re-implementation
agreed with the reducer over 400 random event orders, and a model-free bound — N episodes need
N × 90 s of real irrelevant input, N recoveries need N × 20 s of real relevant input — held over 600
more including pauses and breaks.

## Verification (every figure from a command the architect ran)
- `npm run ci` exit 0 — 63 files, **1,950 tests**, lines 99.15 % (3,177/3,204); message bank 193
  strings with its own self-test catching 50/50 bad; manifest and both secret scans PASS.
- `e2e:attention` 28/28 · `e2e:observation` 39/39 · `e2e:session` 45/45 with 0 failed · `e2e:smoke`
  exit 0. The attention and observation counts move with the machine's idle state and incognito
  access, as their own notes say (D-037).

## Not this day
No interventions, no UI, no AI phrasing, no "return to last relevant tab". Nothing renders the summary
yet — Day 13 does, and inherits a bank where the focused figure is a label-and-value pair precisely so
that no single string can read "0 min on task".
