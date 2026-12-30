# Day 16 — Session A (design)

## What I expected to write, and what the day actually needed
The plan said "overlay + override design". But the overlay's wire protocol was settled on
Day 03 and has not changed since: the two-call injection, the single-use nonce bound to
`tabId` + `documentId`, the benign response set, the `dismissed` outcome on navigation. The
guards were written on Day 09 (`inject.ts`), the build has emitted `overlay.js` as a
self-contained IIFE since Day 05, and `prefs.overlay` has existed since Day 07. Re-deriving
any of that would have been make-work, so OVERLAY_SPEC §0 lists what is already decided and
says plainly that it is not up for re-litigation. The spec covers only what Day 16 adds.

## The real decision, which I did not see coming
**The overlay lands before the sound, and that breaks the ceiling Day 15 built.**

Day 15 gave the policy a single integer, `DELIVERABLE_LEVEL_TODAY = 1`, and that was right
while the build's channels were a *prefix* of the ladder: badge, panel, notification, and
nothing above. The ladder is level 1 notification, level 2 notification + sound, level 3
everything + overlay. Day 16 ships level 3. Day 17 ships level 2. So from tonight the build
can deliver **1 and 3 but not 2**, and an integer cannot say that.

Both obvious ways out are faults this project has already named:
- Returning 3 hands the shell a sound it does not have, and the shell either fails or
  degrades silently — which is B-009, the notification Chrome had blocked and we recorded
  as shown.
- Returning 1 leaves the overlay built, tested and unreachable, which is D-072 committed
  knowingly, and the person who opted into the overlay is exactly the person who would
  never see it.

So the ceiling becomes **the set of channels the shell can actually deliver** (ADR-0009). A
level is deliverable when every channel its rung names is present; one that is not clamps to
the highest level that is. Level 2 clamps to 1 with `clampedFrom: 2` and the notice that
already exists; level 3 does not clamp at all. A Strict user tonight gets notification →
notification (clamped, and told) → overlay: FR-I3's shape with the sound missing, and the
repeat that under-delivers says so instead of pretending.

What makes me reasonably confident this is right rather than clever: it turns the clamp from
a hypothetical into a real configuration. Today's build genuinely is
`{badge, panel, notification, overlay}` with no `sound`, so "level 2 clamps while level 3
does not" becomes an assertion about behaviour rather than a thought experiment. The integer
could not express the case, which is why no test ever covered it.

The `overlay` channel is also the first one whose availability is **per intervention** rather
than per build: it depends on a preference, on a host permission the user can revoke in
Chrome's own UI at any moment, and on whether the drifted tab can run a content script at
all. That is a property the integer could not carry either.

## B-014, closed two different ways (ADR-0010)
Yesterday's deferral was right but the fix turned out smaller than I feared, because half of
it needs no new storage at all.

The **hourly cap is derived**. `InterventionRecord.createdAt` already records every delivery,
and sessions are already indexed by `endedAt`, so `session.start` can seed the last hour from
the records themselves — no schema bump, no migration, and automatically correct after a
crash or a browser restart, because the source of truth is the same record the summary
counts. A stored mirror of a derived number is one more thing that can disagree with itself.

The **mute is persisted**, because nothing can derive a user's intention. One new key, one
integer. And only a *timed* mute carries: a "rest of this session" mute is pinned to a
session that is now over, so re-pinning it to the next one would apply a decision the user
made about something that no longer exists. Muting again is one click and is theirs to make.

That split is the part I want to remember. I had been treating B-014 as one bug because the
two values sat in one object; they are two facts with different natures, and the object was
the accident.

## What I wrote down before building anything
OVERLAY_SPEC §7 lists five things this day cannot prove — visual obstruction by a hostile
page, Chrome's own permission prompt, level 2 (it does not exist yet), the real OS
reduced-motion setting, and whether the overlay *looks* like an interruption someone can
forgive. Day 15's lesson was that my specs are where the untrue sentences live, and they
were untrue in a consistent direction: they described what the product should do without
checking what it could. Writing the limits first is the cheapest correction available.
