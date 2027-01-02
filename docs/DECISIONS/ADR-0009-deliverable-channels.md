# ADR-0009 — The deliverable ceiling is a set of channels, not a level

- **Status:** Accepted (Day 16, architect)
- **Supersedes:** the `maxLevel: InterventionLevel` argument introduced by D-073 on Day 15
- **Relates to:** ALERT_SPEC §3, FR-I3, FR-I6, D-067, D-072, D-073

## The problem Day 16 exposes

Day 15 gave the policy a single integer ceiling, `DELIVERABLE_LEVEL_TODAY = 1`, and a
`maxLevel` argument so the shell could say how far it can really deliver. That was right
for a build whose channels were a prefix of the ladder: badge and panel, then the
notification, and nothing above it.

Day 16 breaks the prefix. The ladder is:

| Level | Channel | Lands |
|---|---|---|
| 1 | notification (+ badge, panel) | Day 15 |
| 2 | level 1 **plus the chosen sound** | **Day 17** |
| 3 | level 2 **plus the in-page overlay** | **Day 16, this day** |

So after today the build can deliver levels 1 and 3 but **not** level 2. An integer cannot
say that. `deliverableCeiling` returning 3 would let a Strict session's second alert decide
level 2 and hand the shell a sound it does not have; returning 1 would leave the overlay
built and unreachable, which is the D-072 fault — a channel nobody can get to — repeated
knowingly.

## The decision

**The shell reports the set of channels it can deliver. The policy derives the level from
that set, and a level whose channels are not all available is clamped to the highest level
that is fully deliverable.**

```ts
type DeliveryChannel = "badge" | "panel" | "notification" | "sound" | "overlay";
type Channels = ReadonlySet<DeliveryChannel>;
```

- A level is **deliverable** when every channel its rung names is in the set. Level 2 names
  `sound`; today's set has no `sound`, so level 2 is not deliverable and clamps to level 1,
  with `clampedFrom: 2` and the existing `alert_channel_unavailable` notice.
- Level 3 names `overlay`, which today's set has **when the user has turned the overlay on
  and granted the host permission for that page** — so level 3 is deliverable per
  *intervention*, not per build. The set is computed at decision time, not at startup.
- `DELIVERABLE_LEVEL_TODAY` goes. `ladderCapped` keeps its job — telling a Strict user at
  session start that their ladder cannot reach its top rung — but asks the channel set.

> **Superseded on Day 17 (D-117, D-119).** The sentence above is a live promise about a function
> that no longer exists, which is exactly the failure mode this ADR's own `DELIVERABLE_LEVEL_TODAY`
> removal was about. "Cannot reach its top rung" was the flaw, not the job: with the overlay
> working and the sound switched off, Strict's ladder has a hole at rung 2 and a top-rung gate says
> nothing. The gate now asks whether **any** rung of the mode's ladder is undeliverable, reads the
> set of missing channels directly so the undetermined ones are subtracted before it opens, and
> `ladderCapped` is retired.

## What a Strict user actually experiences today

Alert 1 → notification. Alert 2 → **notification again**, recorded as level 1 with
`clampedFrom: 2`, and the notice says why. Alert 3 → the overlay.

That is FR-I3's shape (nudge → notification → overlay) with the sound missing, and the one
repeat that under-delivers **says so** rather than pretending. It is monotonic in what the
person is actually given, which is the property that matters; the integer labels are an
implementation detail and the record is free to read 1, 1, 3.

## Alternatives rejected

1. **Keep the integer at 1 and ship the overlay dark until Day 17.** This is D-072 with a
   calendar excuse: a channel that exists, is tested, and cannot be reached. The user who
   opted into the overlay is the one who would never see it.
2. **Raise the integer to 2 and call a soundless notification "level 2".** A level-2
   delivery without its sound *is* a level-1 delivery. Recording it as 2 is precisely the
   class of untruth Day 15 spent itself removing (D-075, D-077, D-082).
3. **Reorder the ladder so the overlay is level 2.** It changes a PRD-level definition to
   suit a build order, and it would have to change back on Day 17.
4. **Let the shell degrade silently** — try the sound, carry on without it. Day 15's B-009
   was exactly this shape: a notification Chrome had blocked, recorded as shown.

## Consequences

- `AlertContext.maxLevel` becomes `channels`. Every call site and test that passes a level
  passes a set; `tests/unit/policy/*` gain cases where the set is non-contiguous, which is
  the case no test can currently express.
- The clamp becomes testable in a way it is not today: a build with `{badge, panel,
  notification, overlay}` and no `sound` is a real configuration, so "level 2 clamps while
  level 3 does not" is an assertion about behaviour rather than a hypothetical.
- The record's `level` and `clampedFrom` keep their meanings. No stored shape changes, so
  there is **no migration** — which is why this is an ADR about an argument type and not a
  data-model gate.
- Day 17 adds `sound` to the set and the gap closes with no further change to the policy.
