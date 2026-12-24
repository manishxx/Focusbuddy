# Day 09 — Activity monitoring

Started 2026-11-22 (Session A and most of B), finished 2026-12-24 after a usage-limit pause.

## What was built
The pipeline that notices which page you are actually on, with privacy enforced by construction
rather than by review:

- Six Chrome listeners, no polling, coalesced at 150 ms with a 1 s per-tab rate limit that defers
  rather than drops a flood's last event.
- A three-state gate so that with no ACTIVE session — or a paused or on-break one — a listener
  returns before touching any Chrome API (AC-20 is proven by counting calls, not segments).
- A pure, total pipeline: scheme gate, incognito drop, host normalisation, exclusion on the raw
  URL **and fragment**, internal pages, placeholder titles, reduce-for-storage, dedup.
- Exclusion data extended: `paths.ts` (sensitive path segments) and `terms.ts` (sensitive search
  terms), on top of Day 08's single sensitive-host source.
- Segments opened, extended and closed in the reducer, with a seq-named `CloseSegment` effect.
- `data.deleteAll` steps 1–3 and 7, inside the engine queue.
- An injection adapter that awaits `readyHardened` (SECURITY R7), shipped but deliberately not
  wired in: there is nothing to inject until the Day 14 overlay.

The classifier is **not** here (Day 11). Day 09 produces `UNCERTAIN`/`unclassified` for anything it
cannot decide from exclusion, internal or placeholder rules, so it can never produce RELEVANT or
LIKELY_IRRELEVANT and no intervention can fire from a page nothing has judged.

## Decisions
D-028 (nothing title-derived is persisted — `obsKey` removed), D-029 (the classifier boundary),
D-030 (the pipeline spec), D-031 (the implementer's 14 questions and my 4 probe findings),
D-032 (the review's 13 items), D-033 (path separators narrowed back after probing the fix).

## Test results (all run by me, not reported by an agent)
```
npm run ci               exit 0   46 files, 1,499 tests, lines 99.13 % (2,638/2,661)
                                  typecheck, eslint --max-warnings=0, prettier, message lint,
                                  manifest guard, secret scan, build, dist manifest + dist secrets
npm run e2e:observation  exit 0   checks: 38/38  (real Chrome, headless)
npm run e2e:session      exit 0   44/44
npm run e2e:smoke        exit 0
```

My own probe of the final exclusion matchers:
```
EXCL  /login              EXCL  /en/login.php       EXCL  /wp-login.php
EXCL  /us/en/signin       EXCL  /en-gb/checkout     EXCL  /users/me/password
EXCL  /settings/2fa       EXCL  /payment-methods    EXCL  /de_DE/account
  ok  /courses/accounting/cart-theory    ok  /blog/how-to-login-safely
  ok  /shopping-cart        ok  /passwords-explained    ok  /wiki/bank_account
  ok  /no-account-needed    ok  /verify-email           ok  /loginhelp
  ok  /myaccounts           ok  /login-step2 (the accepted cost of D-033)
  ok  how clay is fired in a kiln     EXCL  i got fired yesterday
  ok  css transition timing           EXCL  gender transition
```

## Not executed / not proven
- **AC-21 "monitoring on" in a real browser.** Chrome gives an unpacked extension no incognito
  access in a scripted profile. Unit-tested; now owner check M23.
- Chrome 120 (M22 approval still outstanding), real safe-mode boot, full browser restart (J10).
- m9 (clock skew opening a segment before the previous closed) could not be reproduced; the clamp
  is defensive and the finding is recorded as unproven.

## Issues found and fixed
7 by me (4 in the original code, 3 in the fixes), 13 by the independent review, 14 spec ambiguities
raised by the implementer of which 3 were real design faults in my own spec. The worst was C1: a
crash between persist and effects closed the wrong segment and credited one host's minutes to
another, silently. The most product-relevant was M5: nothing observed the tab a session starts on,
so the flow the whole product is built around recorded nothing.
