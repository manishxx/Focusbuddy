# Day 15 — Session B (implementation)

Two Tier 2 `opus` implementers on disjoint files, with the policy function's signature fixed in the
spec so the second was not blocked on the first. Neither committed anything.

- **B1 — `src/core/policy/`**: `decideAlert`, quiet hours, the ladder, the limits, the clamp, and
  73 tests.
- **B2 — the reducer, the shell, the router, the panel and the bank**: the call site, the
  persist-before-deliver protocol, the notification with its two actions, the clamp notice,
  `intervention.respond`, `mute.set`, the `mute-and-pause` command, the panel's action set, and
  then four follow-ups I sent back.

## Both of them found faults in my spec, and both were right

**B1 refused to wire D-067 and told me why.** The notice was tied to a clamp appearing, and a clamp
never happens on a Strict session's first alert — Strict at repeat 0 decides level 1, and level 1 is
what this build delivers. Cooldown and caps make one alert the common session, so the user the rule
exists for would never have been told. It exported `ladderCapped(mode, maxLevel)` and left the
wiring to me. I verified by reading the clamp (`level < decided`) and ruled: the trigger is the mode
and the ceiling, known before any alert fires (D-072). I had specified the *symptom* of
under-service instead of its *cause*, and the symptom does not occur in the common case.

**B1 also showed my declared signature could not work.** `decideAlert(state, prefs, now)` has no way
to mint the `interventionId` its own return type carries: core has no id source, and minting one
there would need `Math.random()` or module state, both banned. It added a required fourth argument
— structurally the reducer's own `ctx` — and made it required rather than optional so a stale call
site fails to compile instead of silently taking a default level. And it decided, correctly and on
its own, that the deliverable ceiling is an **argument, not a preference**: on `Preferences` it would
be stored and editable, so a record from a later build could claim a level this build cannot deliver,
which is D-067's failure arriving through the data layer (D-073).

**B2 answered the objection I was drafting before I could send it.** I found `decideAlert` optional
on the reducer context and started writing a ruling that it be made required — a capability that
silently does not exist is the Day 14 failure in its purest form. Then I read the engine:
`decideAlert` is **required** in `EngineOptions`, so `createEngine` cannot compile without it. The
guarantee sits at the boundary that matters, and my version would have churned every existing test to
buy nothing.

**B2 also chose the call site better than I would have.** Not inside `withDrift`, which returns its
input unchanged when the evaluation moved nothing — and a *repeat* falls due precisely when nothing
has moved, so a user sitting on one irrelevant page would have been alerted once and never again.
In `observation` and `tick` instead, after the drift result is applied, at a cost of at most one
tick's latency (D-076).

## What I refused

B2 asked to persist `policy.lastInterventionId` so the panel could still answer a check-in after a
worker restart. Refused (D-074): the dropped `pending` was never counted, so no cooldown applies and
the next tick delivers a fresh check-in with a live id — the gap is one tick, and a stored id to
cover thirty seconds is a field that can go stale, be forged or outlive its episode. **But the
disabled "Back to task" was wrong**, and the fix was already in the contract: `recovery.focusLastTab`
exists for exactly this. Going back to your tab is navigation, not an answer.

And I refused to let the summary wait. It still hard-coded `interventions: 0`, which from today is
*false* rather than empty — someone nudged three times and told by their own summary that they had
none. **That is the third time in two days that this product decided something true and told nobody**
(D-061, D-072, now D-075), and the pattern is the thing to fix.

## What the implementers volunteered against themselves
B1: quiet hours' epoch-to-local-hour mapping is not proved, because the test asks the same `Date` the
code asks and so inverts the reading under test; no test crosses a DST transition. B2: the test that
"the shell wires the real policy" would pass against a stub, and its restart test proves a seed
round-trips rather than that Chrome's storage survives a real worker death. Both said so before I
looked. The second is why ALERT_SPEC §7.5 asks for an e2e, which I had left out of the brief — my
scoping error — and which is being written separately by the author of the Day 14 harness.
