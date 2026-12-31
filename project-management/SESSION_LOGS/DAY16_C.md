# Day 16, Session C — test, review, and the defect that ended the day open

**Date:** 2026-12-30 · **Orchestrator:** Claude Fable 5.2 (tier 1, per D-002 the exact version is
what `/model` was set to; the tooling does not report it) · **Branch:** `feat/day-16-overlay`

## What this session was for

Unit tests were green at the end of Session B — 87 files, 2,494 tests — and the day looked finished.
It was not. This session produced the acceptance evidence (D16-C4), and that evidence found that the
day's headline feature did not work.

## The order things happened in, because it matters

1. **The independent review (D16-C1)** found four actionable defects and, by reading the board, the
   missing e2e task. B-015 to B-018 were fixed with controls. D-100 records why the e2e had no row.
2. **The e2e author (D16-C4)** wrote `tests/e2e/overlay.mjs` (~1,700 lines) and ran it three times in
   Chrome 159. **73/75 checks, 5 named skips, exit 1.** Two red checks, both real product defects,
   both reproduced in all three runs.
3. **The architect's owed control re-run (D16-C5)**, done once the tree was free: all four of
   B-015…B-018 bite. Evidence is in `BUG_TRACKER.md`. D-084 is satisfied for those rows.
4. **The fix (D16-C6)** was implemented against ADR-0011 and is green on `npm run ci`.
5. **The independent review of the fix (D16-C7) and the e2e re-run (D16-C8) did not happen.** Both
   agents died on a five-hour account usage limit before delivering anything. Neither produced a
   report, and nothing is being claimed on their behalf.

## The finding that matters

**B-021 / D-104: the overlay was torn off the page 6, 8 and 21 ms after it mounted.** A real Strict
session, real drift to rung 3, the overlay really mounting on the drifted page — and the page's own
MutationObserver recording it leaving again before any human could see it. AC-05's three interaction
promises were true of the content script and unreachable through the product.

Four lines in four files, each correct on its own: `ShowOverlay` queues one `confirm` (D-093, which
is *why* `deliveredVia` can name the overlay), `confirm` deletes `pending`, every state notification
calls `removeStale`, and `removeStale` kept an overlay only while a level-3 `pending` stood. The
delivery destroyed itself.

**`tests/unit/overlay/lifecycle.test.ts:246` asserted this.** Honestly, in good faith, with a clear
comment. That is why a green 2,494 said nothing: a feature assembled from separately-tested correct
parts is not tested, and the thing AC-05 promises is a thing a person *does*.

The root cause is a confusion the architect built in: `pending` means "a delivery has been
attempted", never "the user has not yet answered". Levels 0–1 never exposed it because a badge, a
panel line and an OS notification are fire-and-forget — the overlay is the first channel with a
presence to reconcile at all. Ruled as ADR-0011 and OVERLAY_SPEC §2.1: **an overlay stays up until
the person answers it, the clock answers for them, or the session stops being ACTIVE.**

## Where agents corrected the architect this session

This is the fifth day running where that list is the most useful part of the log.

- **The e2e author** proved `clampedFrom` is persisted nowhere, so the acceptance criterion the
  architect wrote for it ("records `level: 3` with `clampedFrom`") described a record the product
  cannot write. It asserted the clamp by its consequence and wrote the limit into the suite (D-107).
  Second time in one day that an agent proved a specified assertion could not be written (D-097).
- **The implementer** found that the architect's acceptance criterion for a Gentle session's
  session-start notice was simply wrong — `decidedLevel` is 1 for every non-Strict mode, so
  `ladderCapped` is false and the block never runs. `tests/unit/engine/alerts.test.ts` has asserted
  that since Day 15. Verified; the architect was misremembering its own D-102 row, which says the
  same thing.
- **The implementer** declined to fix the residual it had surfaced, because fixing it would have
  broken an acceptance criterion the architect wrote. That was the right call and it exposed a real
  modelling error: `ladderCapped` conflates "the top rung is unreachable" with "some rung is
  unreachable". With the overlay working, Strict's ladder has a **hole at rung 2**, not a cap
  (D-109). Day 17 dissolves it.
- **The implementer** flagged a behaviour change beyond the one it was asked for — an overlay now
  outlives a later level-1 check-in — and asked for sign-off rather than deciding it. Granted
  (D-108), and the arithmetic supports it more strongly than the implementer claimed: strict's
  cooldown floor is 3 minutes and the overlay TTL is 2, so the case is reachable only through a
  late-firing alarm.

Also worth recording: the e2e author reported **six of its own harness bugs** and what each cost,
including the one that would have let a broken run look like a quiet one. Three were the exact shape
this project keeps failing at — a suite that passes while proving less than it claims.

## What the architect verified itself

Not a substitute for D16-C7, and not recorded as one. Before commissioning the fix: all four lines
of the B-021 mechanism, and the `deliverableChannels()` ordering behind B-022. After the fix, four
risk points read directly in the source — that `answered()` cannot record on any path, that a
*refused* response cannot take down a live overlay (`onAnswered` sits after both failure returns),
that the overlay's own answer cannot double-remove (`forget()` nulls `showing` first), and that the
undetermined set reaches exactly one expression and never a decision, a clamp or the gate.

`npm run ci`: **exit 0, 88 files, 2,513 tests**, run by the architect on the settled tree.

## Status at the end of this session

**Day 16 is implemented, unit-green, reviewed, and measured in a browser.**

After the usage limit lifted, both blocked agents resumed from their saved work and both delivered.

- **The independent review (D16-C7)** found four defects and would not sign off without one:
  B-024, where `lastObservation` had a single writer and no reset, so the B-022 fix held only for
  the first session of a worker's lifetime. It also caught that ADR-0011's "exactly three events and
  nothing else" was false as written — `overlayTabGone` and `deleteAll` also remove an overlay, and
  both are correct — which is now amended in the ADR and the spec rather than defended (D-111).
- **The e2e re-run (D16-C8)** proved B-021 fixed: the overlay lived **10,026 ms** and came down only
  on a trusted Escape, and AC-05's three interaction bullets hold through the product. It also found
  **B-028**, an S2 that the code review had just missed — D-104's hook wired to only one of
  `createResponder`'s two instances, so an answer in the side panel left the overlay standing.
- Both defects were fixed, and run 5 confirmed B-028 in Chrome: the overlay comes off the page
  **10 ms after the answer is recorded**, with the session still ACTIVE so the removal cannot be
  `removeStale`'s doing.

What is recorded as *not* established, in the tracker and in OVERLAY_SPEC §8.11 rather than only
here: **B-024 has no unit test and the e2e does not evidence it.** `sw.ts` cannot be imported under
vitest, and the suite's own author said before its run that its B-024 checks are consistent with the
fix and cannot prove it, because Strict + overlay ON shows the same sentence either way. Settling it
needs `sw.ts`'s observation facts extracted the way `overlayLifecycle` was, which would also settle
B-019. That is a Day 17 task.

One last architect call (D-113): the suite's remaining red encoded **Day 17's** contract, not Day
16's, and a suite that exits 1 forever cannot gate anything — the next real failure would hide
behind the standing one, in the one file that caught both of this day's worst defects. The future
expectation is now the sixth named skip; what the product owes today is asserted in its place.

## The count that matters most

Of Day 16's defects, **three were compositions of separately-correct, separately-tested parts**
(D-104, D-110, D-112) and **two were true-sounding comments of mine standing in for a check**. Five
agent reports corrected the architect on something, twice by proving an assertion I had specified
could not be written at all. No control that mattered was run by whoever wrote the thing it tested.
