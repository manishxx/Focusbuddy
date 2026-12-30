# Day 15 — Session A (plan and design)

Branch `feat/day-15-alerts`, cut from `b6a95da`. `docs/ALERT_SPEC.md` v1.0 written; five decisions
recorded, D-067 to D-071.

## What this day actually is
Day 12 built an evaluator that notices drift and deliberately fires nothing. Day 13 gave the user a
panel. Day 14 ran the whole thing in a browser for the first time and found that the one nudge the
product already had was dead. Day 15 is where interrupting becomes a policy rather than an effect.

## The four questions I had to settle before delegating

**Where the policy lives.** Pure core, `src/core/policy/`, one function — `decideAlert(state, prefs,
now)` — consumed by the reducer, like the classifier and the drift evaluator before it. Nothing new
in the architecture; this is the third time the same shape has been the right answer.

**What happens to levels the product cannot deliver.** The ladder tops out at a sound (Day 17) and an
overlay (Day 16). The tempting move is to let Strict quietly collapse to Gentle and fix it when the
channels land. That is Day 14's unpublished drift phase wearing a different hat: the product deciding
something true and telling nobody. So the policy decides the level, delivery is clamped to what the
shell can really do, `clampedFrom` records the difference, and a notice tells the user (D-067). A
person who chose Strict, got Gentle, and was never told has been lied to by omission.

**How a silence is observed.** Every refusal returns a named reason from a closed set, and the order
of the checks is fixed and asserted (D-068). AC-06 is not provable against a function whose only
output is "no", and Day 14's standing lesson is that a test which cannot tell "correct" from "did
nothing" will pass on a broken product. The user's own choices are checked first, so a muted session
never reports a cap.

**What `pending` has been for since Day 07.** It is the crash-safety record, and D-069 finally spends
it: write it, persist, deliver, settle. A delivery that failed moves no counters, because a user who
was never interrupted has not spent a cap. A `pending` that survives a restart is dropped — we cannot
know whether Chrome showed it, and a stale check-in for a drift that is long over is worse than a
missed one.

## What I deferred, as decisions rather than silences
Adaptive's escalation (D-071). FR-I4 escalates after an *ignored* alert, and "ignored" is not "no
response" — someone who saw the badge and went back to work responded perfectly and sent nothing.
Day 20 owns the adaptive rules and will have the response data. Adaptive ships behaving as Gentle,
with the data written in the shape Day 20 needs, and the spec says so where a reader will find it.

Also written down in §6, before anyone asks: level 2 and 3 are tested as decisions and never as
deliveries; a real OS suppression cannot be produced in headless Chrome; and `chrome.commands` has
no programmatic trigger, so the keyboard shortcut is an owner check.

## Delegation
Two Tier 2 `opus` implementers on disjoint files, with the policy function's signature fixed in the
spec so the second is not blocked on the first: B1 owns `src/core/policy/` and its tests, B2 owns the
reducer, the shell, the router, the panel and the message bank. One open question each, handed over
rather than guessed: B1 says where the channel ceiling comes from, B2 says where in the drift path
the policy should be called.
