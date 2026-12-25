# Day 12 — Session A (plan and design)

Branch `feat/day-12-drift`, cut from `5b398ab`.

## Output
`docs/DRIFT_SPEC.md` v1.0, decisions D-044 and D-045.

## A bug found while reading, not while testing
`endingEffects` never closes the open segment. Every session's summary would therefore be missing the
final stretch — the part the user was actually doing when the timer went off. It is the same shape as
Day 10's C2 (close at the transition's own time, never at `now`), and it is in the spec as a required
fix rather than left for a reviewer to find.

## The ethical requirement
D-045 is the one part of this day that is not a numerical problem. A user whose own task is sensitive
has every page excluded by design, so the naive summary tells them they did nothing — aimed exactly
at the person the exclusion list protects. The durable part of the fix is the **lint**: "you did
nothing", "no activity", "unproductive", "wasted" and their variants fail the build from now on,
whatever a later day writes.

## Next
Session B: one `opus` implementer, bounded to the drift evaluator, the summary builder, the ENDING
close and the message bank. The reviewer will be a different agent.
