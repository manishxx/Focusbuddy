# Gentle alerts — the intervention policy, v1.3 (Days 15–16)

**v1.2 amends v1.1 after the independent review and the first run in a real browser.** §1.5 and
§4.4 are rewritten (D-080: dropping an attempted delivery uncounted was itself a way to interrupt
someone twice), §3 loses the notification's second button until `session.addRelevant` exists
(D-078), §4.3 gains the denied-permission check it already claimed (D-082d), §5.1's statement of
where the cooldown check sits is corrected, and §7.5 is reworded — it described a silent wake the
product never had. Each change is a row in the decision log, and each exists because something
written here was not true of the code.

Implements FR-I1, FR-I2, FR-I5, FR-I7, FR-I8, FR-I10, FR-I11, FR-I12, BR-6, BR-7, NFR-3,
and AC-04, AC-06 and AC-08 as automated tests. Day 12 taught the product to *notice* drift
and fire nothing (DRIFT_SPEC §1.1). This day decides what to do about it.

Day 14 is the reason this spec is suspicious of itself. Thirteen days of green tests said the
recovery notification worked; the first real run showed it had never once fired. So every rule
below names the test that would fail if it were broken, and §6 lists what Day 15 **cannot** prove.

## 0. Scope, and what is deliberately not here

| In | Out, and where it goes |
|---|---|
| The policy: when to interrupt, at what level, and when to stay quiet | The overlay itself — **Day 16** (D-058) |
| Cooldown, hourly cap, session cap, per-episode repeat limit | The sound itself — **Day 17** |
| Quiet hours, mute, the `mute-and-pause` keyboard command | Adaptive's feedback loop — **Day 20** (§5.3) |
| Level 0 (badge + panel) and level 1 (notification), which are the two channels that exist | The settings UI for any of this — Day 20 |
| `intervention.respond` and `mute.set`, today answering `not_implemented` | The recovery assistant — Day 18 |

**The honesty rule for the two missing channels (D-067).** Strict mode's ladder tops out at a
sound and an overlay, and this product can do neither yet. The policy still *decides* level 2 or
3 — the decision is the part being specified and tested — but delivery is clamped to the highest
level the shell can actually perform, and `clampedFrom` records the decision that was not kept.

**Amended v1.1 (D-072): the notice is raised from the mode and the ceiling, NOT from the clamp.**
v1.0 tied `alert_channel_unavailable` to `clampedFrom` appearing, which never happens on a Strict
session's *first* alert — Strict at repeat 0 decides level 1 and this build delivers level 1, so
nothing is clamped. Cooldown and caps make one alert the common session, so the very user this rule
exists to protect would never have been told. The trigger is the ladder gate, known before any
alert fires, raised at session start. **v1.4 (D-117, D-119):** that gate was
`ladderCapped(mode, ceiling)` — wrong twice over by now, since the second argument has been a
channel *set* rather than a ceiling since ADR-0009, and the function itself is retired. The gate
is `missingChannels(ladderRungs(mode), channels)`, minus the channels nobody has asked about, and
it asks about **every** rung rather than the top one. `clampedFrom` stays on the decision as the record
of decided-versus-delivered, and is still the right trigger for a quiet-hours downgrade (§5.2),
which is a real clamp. The failure
this forbids is the quiet one: a user who chooses Strict, is interrupted exactly as gently as
Gentle would have been, and is never told. Suppression that nobody can see is the same bug as
Day 14's unpublished drift phase.

## 1. Principles

1. **Not interrupting is the default.** Every rule below can only ever *reduce* interruption,
   except the one that decides a drift episode deserves a first alert at all.
2. **Every silence has a named reason.** "Nothing happened" is a decision with a cause, and the
   cause is returned, recorded and testable — never an early `return` nobody can observe. AC-06
   is unprovable otherwise, and Day 14 is the standing argument for it.
3. **One episode, one conversation.** A drift episode gets an alert, then a bounded number of
   repeats, and never a fresh conversation for the same drift.
4. **The user's own actions outrank the policy.** Mute, break, pause and stop take effect
   immediately and are never overruled by a cap, a cooldown or an escalation.
5. **Nobody is interrupted twice because the worker restarted** (NFR-3, AC-02). v1.1 said
   "nothing is *delivered* twice", and the code satisfied that reading exactly — the same
   check-in was never re-shown — while a user could still be interrupted twice inside one
   cooldown, because an attempted delivery that was dropped uncounted left no limit standing
   (D-080). The rule is about the person, not about the message.
6. **The copy carries no judgement** (FR-I8). The bank lint already bans the phrasing; the new
   keys go through it like every other string.

## 2. Where the policy lives

`src/core/policy/` — pure, no `chrome`, no clock, no storage, like `src/core/classify` and
`src/core/session/drift.ts` before it. One function is the whole decision:

```ts
decideAlert(state: ActiveState, prefs: Preferences, now: number, ctx: AlertContext): AlertDecision
type AlertContext = { newId: () => string; maxLevel?: InterventionLevel };
```

**Amended v1.1 (D-073):** v1.0 declared three arguments, which could not mint the `interventionId`
the `deliver` branch carries — core has no id source, and minting one in core would mean
`Math.random()` or module state, both forbidden. `ctx` is structurally the reducer's own `ctx`, so
`decideAlert(st, prefs, ctx.now, ctx)` type-checks unchanged. It is **required**, so a call site
still written to the old contract fails to compile instead of silently taking a default level.
`maxLevel` is the deliverable ceiling and is an **argument, not a preference**: what the shell can
deliver is a property of the build and the runtime grant, not of the user's wishes, and on
`Preferences` it would become stored and editable — a record from a later build could then claim a
level this build cannot deliver, which is the invisible under-service D-067 forbids. It defaults to
1, so an omitted ceiling gives the honest answer rather than an optimistic one.

```ts
type AlertDecision =
  | { kind: "deliver"; level: InterventionLevel; clampedFrom?: InterventionLevel;
      interventionId: string; episodeId: string; repeat: number }
  | { kind: "silent"; reason: SilenceReason };

type SilenceReason =
  | "not_drifted"        // the phase is not DRIFTED: there is nothing to alert about
  | "muted"              // policy.mutedUntil is in the future (FR-I11)
  | "cooldown"           // inside the mode's cooldown since the last delivery (FR-I2, FR-I3)
  | "hourly_cap"         // maxPerHour, or the hard ceiling of 6 (FR-I7)
  | "session_cap"        // maxPerSession (FR-I7)
  | "episode_repeats"    // this episode has had its first alert plus its two repeats (FR-I7)
  | "already_pending"    // an intervention is created and not yet settled (§4)
  | "not_active";        // paused, on break, ending, or no session (FR-I7 via AC-08)
```

The reducer calls it; the shell executes what comes back. The decision is a value, so a test can
assert *why* the product stayed quiet, not merely that it did.

### 2.1 The order of the checks is part of the contract

`not_active` → `muted` → `not_drifted` → `already_pending` → `episode_repeats` → `cooldown` →
`session_cap` → `hourly_cap`. Fixed, and asserted, because the reason a user is told — and the
reason a test reads — must not depend on which check happened to run first. The user's own
choices (`not_active`, `muted`) come before everything, so a muted session never reports a cap.

## 3. The ladder and the modes

| Level | Name | Channels | Available today |
|---|---|---|---|
| 0 | nudge | badge + the panel's status row + the in-panel action set | **yes** |
| 1 | notification | level 0 **plus** a native notification carrying **one** action | **yes** |
| 2 | notification + sound | level 1 plus the chosen tone through the offscreen document | **no — Day 17** |
| 3 | overlay | level 2 plus the in-page overlay | **no — Day 16** |

- **Gentle** (FR-I2) delivers level 1 and never escalates. Cooldown default 15 min, floor 10.
- **Strict** (FR-I3) starts at level 1 and escalates one level per repeat within the episode, to
  3. Cooldown default 5 min, floor 3.
- **Adaptive**'s cooldown floor is **5 min**, the validator's own minimum for it; v1.0 gave floors
  for gentle and strict and forgot adaptive (D-073).
- **Adaptive** (FR-I4) starts at level 1 and, this day, behaves as Gentle: escalation on an
  *ignored* alert needs a definition of "ignored" that Day 20 owns (§5.3). `policy.level` is
  written so Day 20 needs no migration.

**The notification carries "Back to task" and nothing else, until `session.addRelevant` ships.**
FR-I5's two-button row is still the target. But `intervention.respond` answers `not_implemented`
for `relevant`, a notification button has nowhere to show an error, and the first run of these
buttons in a real browser found that clicking the second one does literally nothing. A control
that cannot act must not be offered (D-078). The panel keeps showing the action greyed out, which
is honest, because a greyed control explains itself and a notification button does not.

`clampedFrom` is set whenever the decided level exceeds what the shell can deliver. The shell
records the `alert_channel_unavailable` notice; the panel shows it once per session.

**v1.3, and an admission.** That second sentence was false from the day it was written until
Day 16. There was exactly one raise site for the notice and it was driven by `ladderCapped`,
which asks only whether a mode's **top rung** is reachable — so a clamp on a middle rung told
nobody anything. D-072 found this hole in the session-start case and closed only that case; the
per-decision case stayed empty, and I wrote ADR-0009 on top of it repeating the promise. The
notice is now raised from `clampedFrom` as well (D-087).

**v1.4, Day 17 — the rest of that admission.** Adding the notice's second raise site did not fix
the gate that decides whether either site speaks, and `ladderCapped` went on asking about the top
rung for one more day. D-117 replaced it with "is any rung undeliverable", D-119 retired it, and
both sites now read one exported primitive, `missingChannels(ladderRungs(mode), channels)`. Also:
`alert_channel_unavailable` is **retired** (D-114) — its copy said check-in sounds were not in
this version, which Day 17 made false — and the codes are now `overlay_disabled` and
`sound_disabled`, chosen by the rule that the sentence names **the highest rung the user has
given up** (D-115).

**A rung names the channel it introduces, not every channel beneath it** (D-088). Level 2 names
`sound`; level 3 names `overlay`. Read cumulatively, level 3 would need a sound this build does
not have, every level would clamp to 1, and the overlay would be unreachable — the outcome
ADR-0009 exists to prevent. So a level-3 delivery today carries the overlay and the notification
and no sound, and is recorded as `level: 3` with no `clampedFrom`. That is honest because `level`
is the **decision** and `deliveredVia` is the **fact**: the missing sound is visible in the
channel list rather than hidden by it. The record would only lie if it claimed a rung and named
no channel for it, which is why `deliveredVia` gains `"overlay"` when the overlay really ran.

## 4. Delivery is persisted before it is performed

The §1.5 rule, made concrete, and the reason `pending` has been in `ActiveState` since Day 07:

1. The reducer writes `pending` — `{interventionId, episodeId, level, createdAt, tabId, host?}` —
   and increments nothing else.
2. The state is persisted. Only then do the effects run (the engine's existing rule).
3. The delivery effect is performed, and its outcome comes back as a `confirm` input:
   - **shown** → `policy.deliveredAt` gains `now`, `sessionCount` rises by one,
     `repeatsByEpisode[episodeId]` rises by one, `lastDeliveredAt` is set, `pending` is cleared.
   - **failed** (notifications denied, the OS suppressed it — FR-I10) → `pending` is cleared, the
     counters are **not** touched, and the `notifications_unavailable` notice is raised. A user
     who was never actually interrupted has not spent a cap. **A denied permission is checked,
     not assumed**: Chrome resolves `create` with an id even when the extension's notifications
     are blocked, so an adapter that trusts the id records a delivery nobody could have seen, and
     the one user who most needs the `notifications_unavailable` notice is the one who never gets
     it (D-082d). v1.1 named this cause and §6 claimed `getPermissionLevel` was readable, while
     nothing in the product read it.
4. On startup, a survivor is settled by **what the product actually knows about it**, which is
   whether Chrome was ever asked (D-080):
   - `pending.attemptedAt` **set** — the delivery effect was reached, so a notification may well
     be on the user's screen. It is settled as a delivery: the record is written and every
     counter moves, so the cooldown is spent and the next check-in waits its turn. We cannot say
     the user saw it; we can say we asked, and under-counting an interruption that happened is
     the same untruth as over-counting one that did not (the same reasoning as D-077).
   - `pending.attemptedAt` **absent** — the worker died before the effect ran, so nothing was
     ever shown. Cleared without delivering and without counting, as v1.1 said.

   Either way the survivor is **never re-shown**: re-raising a stale check-in for a drift that may
   be long over is worse than missing one. v1.1 reasoned only about that re-showing and never
   asked what dropping an attempted delivery does to §5 — and the answer was that it reset the
   cooldown, both caps and the episode's repeat count at once.

This is the only part of the day that can produce a double interruption, so it gets the e2e, not
just unit tests — and the first version of that e2e ran this very sequence while treating the
second delivery as its pass condition. A test can assert the wrong thing confidently.

## 5. Fatigue limits (FR-I7)

### 5.1 The numbers
- Cooldown: per mode, from `prefs.cooldownMin`, floored per mode as in §3 — **the floor is
  enforced in core**, not trusted to the prefs validator, because a stored value older than a
  validator change must not be able to interrupt someone every minute. **Since ADR-0010 the
  cooldown is not bounded by the session** (D-090): `lastDeliveredAt` is seeded at
  `session.start` from the deliveries of the hour before it, so a new session begins inside the
  previous one's cooldown. v1.2 and the policy's own comment both said "since the last delivery
  **in this session**", which stopping and restarting turned into a way to buy an immediate
  interruption — the same hole as the cap it was found beside.
- Hourly: `prefs.maxPerHour` (default 4), **hard ceiling 6 in every mode**, also enforced here.
  Counted as `deliveredAt` entries within the last 3,600,000 ms of `now`.
- Session: `prefs.maxPerSession`, default 12.
- Per episode: the first alert plus at most **2** repeats. `repeatsByEpisode[episodeId]` counts
  **every** delivery including the first, so the first alert reads 0 and Strict's rung is
  `1 + repeat`. A repeat inside the cooldown that has **not** yet used its three alerts is
  reported as `cooldown`; once it has, `episode_repeats` wins, because §2.1 puts that check
  **before** the cooldown. v1.1 and D-073 both said "the cooldown check is second"; it is sixth.
  The conclusion they drew was right for the case they described, and the stated order was wrong
  — the code and `order.test.ts` implement §2.1, which is the contract (D-073).

`policy.deliveredAt` is capped at 50 entries by the stored-data validator, so it is pruned to the
last hour on every write. Pruning on write, not on read, keeps the record small and keeps the
hourly count honest after a worker restart.

### 5.2 Quiet hours downgrade, they do not silence (BR-6)
"Interventions are visual only" means a level that would make a sound or open an overlay is
delivered **at level 1**, with `clampedFrom` set. It does not mean the check-in is skipped. The
distinction matters: someone who set quiet hours asked for peace, not for the product to stop
working at night.

### 5.3 What "ignored" would mean, deferred
Adaptive escalates after an ignored alert. "Ignored" is not "no response": a user who glanced at
the badge and went back to work has responded perfectly and sent nothing. Defining it needs the
response data this day starts recording, over more than one session. **Day 20.** Stated here so
the omission is a decision and not an oversight.

## 6. What this day cannot prove

- **Level 2 and level 3 are decided and never delivered.** The ladder's top half is tested as a
  decision only. Days 16 and 17 must re-run AC-04 and AC-06 once the channels exist.
- **A real OS suppression** (Focus, Do Not Disturb) cannot be produced in headless Chrome.
  `getPermissionLevel` is readable; DND is not. The `failed` path of §4.3 is unit-tested through
  the port and belongs on the owner's manual list.
- **The `mute-and-pause` keyboard command** cannot be driven by CDP: `chrome.commands` has no
  programmatic trigger. The handler is unit-tested and the shortcut itself is an owner check.

## 7. The acceptance bar

1. `decideAlert` returns a named reason for every silence, and §2.1's order is asserted.
2. AC-04: Scenario C held past the drift threshold in Gentle mode produces **exactly one** alert
   carrying the task name within the cooldown, and the badge changes.
3. AC-06: repeated drift never exceeds the hourly or session cap and never comes sooner than the
   cooldown — driven by a real sequence, not by calling the policy in a loop.
4. AC-08: a 10-minute break fires nothing for 10 minutes, and the break-over prompt still comes.
5. A `pending` that survives a worker restart is **never re-shown**, and the wake that follows is
   not silent: startup settles the survivor by `attemptedAt` (§4.4) and then re-decides, so a user
   who is still drifted gets a fresh, fully counted check-in moments later. v1.1 wrote this rule as
   "delivers nothing and counts nothing", which describes a silent wake the product has never had;
   the e2e's first run failed three checks written to that reading, and the reading was mine, not
   the code's. Proved in `tests/e2e/alerts.mjs` against a real worker kill, with the survivor's own
   id distinguished from the fresh one.
6. The clamp is visible: a Strict session on a build with no sound and no overlay raises the
   notice, and a test asserts the user is told rather than quietly under-served.
