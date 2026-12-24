# Day 11 — Session C (test, independent review, docs)

## Independent review
Reviewer: `opus` subagent (exact version unknown), which did not write the code. Verdict
**APPROVE WITH CHANGES** — 0 Critical, 3 Major, 5 Minor, 2 design risks, 4 test-quality findings. It
checked the implementer's three claims about its own tests rather than taking them, and all three
held. Rulings are D-041.

The two findings worth remembering:
- **A confident wrong RELEVANT through the allowlist.** Naming `music.youtube.com` got
  `mixedUse: false`, because the flag was looked up exactly against the parser dictionary while the
  host *match* used a suffix rule. Step 5 then fired and made every title on it RELEVANT, including
  "Top 10 Funny Moments Compilation". Adding a *narrower* allowlist entry turned a correct nudge into
  silence, and my own §3 text promised the opposite. Not reachable through today's parser; Day 13's
  "allow this host" panel is exactly the shape that reaches it, so it is fixed now rather than left
  armed.
- **The stem collision I had warned about, in a phrase I had approved.** The implementer dropped
  "tier list" because `tier` stems to a discarded token, then shipped bare `trailer`, which stems to
  `trail`: "Audit trail" and "Trailing stop" were being called distractions. The authoring rule was
  silent because it only rejects words on a common-words list, so the stems are now on that list and
  the rule rejects the bare forms itself.

## What I did with the editorial problem
I could not simply delete `top N`: PRD Scenario C *is* "Top 10 Football Goals", and with "goals"
banned as a single token, dropping it would have stopped the product's headline drift scenario
firing. So the list is now two tiers — strong phrases fire anywhere, weak ones only on a distraction
host. "OWASP Top 10" on GitHub is work; "Top 10 …" on YouTube is not.

That also repaired something I found reading the data myself: the 27-host list **could not change a
class**. It fires only when the host is not allowlisted, and step 9 returns the same verdict for
exactly that case, so it moved only a reason and a `confidence` nothing reads. Licensing the weak
tier is now what it is for.

## Where the implementer corrected me
Two of its three deviations from D-041 were better than my rulings (D-042): the `-es` guard is
sibilant-based, not vowel-based, because "non-vowel" would have made `pages → pag` while `page` stays
`page` — the very divergence the rule exists to remove; and `gameplay` belongs in the weak tier for
the same stem reason as `trailer`. It also found that my own D-042 ruling made two places assert
something false, which is D-043.

## The best evidence of the day
The implementer's revert harness reported **m2 NOT CAUGHT on its first pass**: the review's finding
"no test asserts the `-es` rule" had been reintroduced one layer down, inside the fix for it. A
harness that only ever confirms is worth little; this one caught its author.

## Verification I ran on the final tree
| Command | Result |
|---|---|
| `npm run ci` | exit 0 — 57 files, **1,793 tests**, lines 99.11 % (3,020/3,047) |
| four e2e suites | run and recorded in the Day 11 daily log |

## Outcome
F-006 (relevance classifier) and F-007 (topic vocabulary) move to REVIEWED. `unclassified` is
producible by no path and still accepted by the validators, proven by an e2e that restarts a real
service worker on a session carrying it.
