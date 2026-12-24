# Day 11 — Relevance classifier

Ran 2026-12-24, Sessions A → C.

## What was built
The part of the product that decides whether the page you are on is the work you said you were
doing. Its verdict is what makes everything downstream either useful or insulting.

- Ten ordered rules, first match wins, replacing Day 09's placeholder: exclusion, internal pages,
  private windows, a user override, an allowed non-mixed host, a vocabulary or phrase hit, a
  distraction rule, an allowed mixed-use host, and finally a host nobody mentioned.
- A topic vocabulary built from the task label, objective, next step and keywords, with one shared
  tokeniser and a deliberately crude suffix stemmer so "chapter" and "chapters" meet.
- Distraction data in two tiers: strong phrases fire anywhere, weak ones only on a distraction host,
  so "OWASP Top 10" on GitHub is work and "Top 10 …" on YouTube is not.
- Topic packs as a format with an empty registry, a size budget asserted by a test, and a selection
  rule (D-039 closes OQ-3).
- 56 labelled fixtures covering PRD Scenarios A–F, each asserting class, reason and confidence.

## The judgement everything turned on
Two asymmetric costs, written as the spec's first two principles. A wrong RELEVANT makes the product
silently useless: you drift and nothing says anything. A wrong LIKELY_IRRELEVANT interrupts someone
who was working. UNCERTAIN is the safe middle — it never starts drift and never fires an
intervention. Every ordering call resolves that way, and the step order is asserted pairwise rather
than left to read correctly.

## Decisions
D-038 (the spec), D-039 (OQ-3: packs are a format, V1 bundles none), D-040 (five faults the
implementer found in my spec), D-041 (the review's eleven items), D-042 (three implementer
deviations, two of them corrections to me, plus the short-stem rule), D-043 (`tier list` stays out,
for a new reason).

## What went wrong, and who caught it
**The implementer found five real faults in my spec before writing to it**, two of which would have
shipped visible wrong behaviour: step 4 was unreachable, because I specified it to read
`sessionOverrides`, which is on `ActiveState` and not the `ActiveSession` the port passes; and step
7's host arm broke AC-03, so an allowlisted YouTube showing "K Nearest Neighbors Explained" would
have been nudged — against the PRD's own statement that Scenario B falls into UNCERTAIN. It also
caught that `"top 10"` could not exist under the tokeniser I had written, though I named it first and
Scenario C turns on it. I withdrew a claim rather than rewording it: the tokeniser does not make
"recognising patterns" and "pattern recognition" meet, under any reading of my own rules.

**The reviewer found a confident wrong RELEVANT reachable through the allowlist.** Naming
`music.youtube.com` got `mixedUse: false`, because the flag was looked up exactly while the host
match used a suffix rule, so step 5 fired and every title on it was relevant — "Top 10 Funny Moments
Compilation" included. Adding a *narrower* allowlist entry turned a correct nudge into silence. It
also found the stem collision I had warned about in a phrase I had approved: bare `trailer` stems to
`trail`, so "Audit trail" and "Trailing stop" were being called distractions.

**The implementer corrected two of my rulings** (D-042): the `-es` guard must be sibilant-based, not
vowel-based, or `pages → pag` while `page` stays `page`; and `gameplay` belongs in the weak tier for
the same stem reason as `trailer`.

**The revert harness caught its own author.** Asked to prove each fix fails against the pre-fix code,
it reported one case NOT CAUGHT: the review's finding "no test asserts the `-es` rule" had been
reintroduced one layer down, inside the fix for it.

## Verification (every figure produced by a command the architect ran)
- `npm run ci` exit 0 — 57 files, **1,793 tests**, lines 99.11 % (3,020/3,047), manifest and both
  secret scans PASS.
- `e2e:attention` 35/35 · `e2e:observation` 39/39 · `e2e:session` 45/45, 0 failed, no errors ·
  `e2e:smoke` exit 0.
- The session suite includes a real upgrade check: a session carrying `reason: "unclassified"` in
  `chrome.storage.local` survives a service-worker restart still ACTIVE. No code path can produce
  that reason any more, and the validators still accept it — the Day 10 lesson (D-036 M4) applied
  before it could bite.

## Not this day
No drift, no interventions (FR-C6 is Day 12). No AI: step 10 is unimplemented and the classifier has
no hook, so nothing can be wired up by accident while D-003 stands. No UI: step 4 honours an override
only if one is already there, and nothing creates one until Day 13 — which is also when the
`mixedUse` fix stops being pre-emptive and starts being load-bearing.
