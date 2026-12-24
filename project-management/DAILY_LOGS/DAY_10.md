# Day 10 — Idle and attention

Ran 2026-12-24, Sessions A → C in one stretch.

## What was built
The part of the product that notices you have gone away, and does so without watching you:

- Two raw signals only — `chrome.idle` (`active`/`idle`/`locked`) and whether a Chrome window has
  focus. Nothing else is read, and neither signal says anything about *what* you were doing.
- `attention` is **derived**, never stored as an independent fact: one pure function
  (`deriveAttention`) maps the two signals to `LOCKED` > `IDLE` > `BROWSER_UNFOCUSED` >
  `ACTIVE_INPUT` by severity. The validator re-derives it for every stored record, so a second
  implementation of the ladder would make its own records invalid.
- A 2 s debounce on losing focus, immediate on regaining it, so alt-tabbing for a moment is not an
  absence. The input is stamped at the confirmed moment, deliberately.
- Segments carry the attention they were observed under, and an attention change closes one row and
  opens the next (AC-19).
- Absence auto-pause: LOCKED ≥ 10 min or IDLE ≥ 30 min, timed from `absentSince` and excluded from
  session time, with the "Continue your session?" prompt shown once when you come back — including
  the case where the machine is already active at startup and no transition is coming.
- Every pause route now closes the open segment, including the browser-closed gap at startup, which
  closes it at `lastSeenAt` so a gap in which Chrome was not running is never credited to a host.
- A migration back-fills the two new raw fields for a session that was running under the Day 09
  build, instead of ending it as corrupt and purging its segments.

## Decisions
D-034 (the attention spec and the derived-not-stored rule), D-035 (the implementer's three design
criticisms, two accepted: the already-idle start and closing the segment on pause), D-036 (the
review's 11 items), D-037 (the stale §5 line, the conditional AC-21 check, and the regain that
cancels a pending unfocus).

## What the review caught
Two Critical. A regain of window focus was suppressed against a flag that is re-initialised on
every service-worker evaluation, so after any restart while Chrome was unfocused the regain was
swallowed for ever and every later segment was stamped `BROWSER_UNFOCUSED` — a session spent
entirely in Chrome would have reported zero focused minutes. And the startup close that was added
this day to stop a row spanning a browser-closed gap closed it at `now`, so it spanned exactly that
gap, with the same minutes also counted as away time.

Five Major: the absence clock reset whenever severity rose (lock an already-idle screen and the
auto-pause slid by up to 10 minutes, banking the difference as session time); the shell never
delivered the focus signal while paused, so the reducer's handling of it was dead code; two
required fields were added under an unchanged `schemaVersion` with no migration, so reloading the
unpacked build with a session running destroyed it; five tests were wrong, one of them passing
vacuously on an empty array; and the platform fact I had recorded about headless `chrome.idle` was
half wrong.

## The platform fact I got wrong
ARCHITECTURE §13 V9 said headless Chrome never fires `chrome.idle.onStateChanged` because there is
no transition to report. I recorded that on the implementer's evidence. The reviewer disputed it, I
re-probed it myself with a throwaway extension, and the reviewer is right: it fires **exactly once**,
`idle`, 1,006 ms after the browser starts, then never again in 40 s, while `queryState` answers
`idle` at every threshold throughout. The conclusion V9 draws survives — the one event arrives
before any session exists, so an attention transition still cannot be exercised headlessly — but the
stated reason did not, and V9 now says what was measured.

## Verification (every figure below was produced by a command the architect ran)
- `npm run ci` exit 0 — 49 files, 1,593 tests, lines 99.08 % (2,802/2,828), manifest and both
  secret scans PASS.
- `npm run e2e:attention` 28/28, with two honest skip notes (no `onStateChanged` in 42 s; both
  thresholds reported `idle`, so there was no attention change to check).
- `npm run e2e:observation` 37/37 — one check fewer than Day 09 by design: the AC-21 segment check
  is skipped with a note when the environment adds no private-window row, which is what proved the
  old version of it was passing vacuously.
- `npm run e2e:session` exit 0, 44/44, no errors. `npm run e2e:smoke` exit 0.

## Not this day
The rule classifier (Day 11) still has not landed: anything the pipeline cannot settle from
exclusion, internal or placeholder rules is `UNCERTAIN`. No intervention fires from attention
alone. `LOCKED` in a real browser and AC-19 end-to-end remain owner checks (M24), as does the
private-window half of AC-21 (M23).
