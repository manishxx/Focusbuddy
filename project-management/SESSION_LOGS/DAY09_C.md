# Day 09 — Session C: Tests, independent review, docs, sync

**Agents/models:** Principal Architect (main session, **Claude Opus 5**); independent reviewer
subagent (`model: opus`, exact version unknown), which did **not** write any of this code; the
implementer subagent resumed twice more for the fix rounds.

## Review
Verdict **APPROVE WITH CHANGES**: 1 Critical, 5 Major, 7 Minor, plus a named list of tests that
would still pass if the code were wrong. The reviewer ran `npm run ci` and the e2e itself, fuzzed
the pure functions (50,000 iterations each over `collapsePath` and `observe`), and modelled a crash
between persist and effects — which is how it found the Critical.

- **C1 (Critical):** `CloseSegment` ignored its own `seq`, so a crash between persist and effects
  closed whichever row was last and credited one host's minutes to another — with no diag code at
  all. The engine's own comment claimed a guarantee the code did not provide.
- **Major:** a failed submit still marked the context current, so the retry was deduped away for
  ever (M2); start-anchored path exclusion let `/login.php` and every locale-prefixed path through
  with its host (M3); `data.deleteAll` steps 2–3 ran outside the engine queue (M4); **nothing
  observed the tab the session starts on**, so the product's central flow — start a task and stay
  on it — recorded no segment at all (M5); `originPattern` emitted an invalid Chrome match pattern,
  and a test asserted it (M6).
- **Two tests certified bugs** (the invalid match pattern; `/help/login` not excluded), one test
  titled "runs every step in order" never checked order, and a privacy scan had two vacuous
  assertions. All rewritten.

All of it is fixed (D-032). The implementer pushed back on two of my rulings with evidence and was
right both times: holding `segSeq` at the cap alone would have left "close the held row, then fail
to re-open it", so a new context past the cap is absorbed into the held row instead; and a boolean
return cannot separate a crash replay from a lost effect, so the close returns an outcome.

## My own probing of the fixes
The D-032 path fix over-shot: making `-` and `_` segment terminators excluded ordinary pages with
their hosts — `/courses/accounting/cart-theory`, `/blog/how-to-login-safely`, `/shopping-cart`,
`/wiki/Bank_account`, `/verify-email`. A student reading course material would have got no credit
for it. Narrowed to `/` and `.` only (D-033), which keeps every case the review named and drops all
eight. Bare `fired` was also firing on "fired clay".

## Verification I ran myself
- `npm run ci` exit 0 — 1,499 tests, 99.13 % lines, every file ≥ 80 %, build, dist manifest guard
  and dist secret scan.
- `e2e:observation` **38/38** in real Chrome: AC-17 across two windows, AC-18's flood and
  placeholder cases, AC-20 proven by counting the SW's own Chrome calls (zero), AC-21 with a
  positive-control leak scan, the v1.4 `current` shape, invariant 2, `data.deleteAll`, and the two
  new session-start checks for M5.
- `e2e:session` 44/44 and `e2e:smoke` exit 0, unaffected.
- My own probe of the final matchers, pasted into the Day 09 daily log.

## Not proven
AC-21's "monitoring **on**" half has not run in a real browser: Chrome gives an unpacked extension
no incognito access in a scripted profile, and there is no CDP or flag to grant it. The pipeline
path is unit-tested; the browser half is now owner check **M23**.

## Next action
Day 10: idle and attention — the `chrome.idle` integration, the attention input the resolver's
`focusChanged(false)` currently has nowhere to send, the 2 s debounce from ARCHITECTURE §13 V7, and
the deterministic idle e2e that the Day 07 restart test could not provide.
