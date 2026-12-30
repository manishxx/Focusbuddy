# ADR-0010 — The user's quiet outlives the session; the hourly cap is derived, not stored

- **Status:** Accepted (Day 16, architect)
- **Closes:** B-014 / D-081
- **Relates to:** ALERT_SPEC §5.1, FR-I7, FR-I11, BR-7, DATA_MODEL §1

## The problem

`ActiveState.policy` is rebuilt from scratch by `session.start`, and it is the only home of
`deliveredAt`, `lastDeliveredAt` and `mutedUntil`. So stopping a session and starting
another clears the hourly cap **and discards a mute the user set**. A 60-minute mute dies
the moment you start a new session, which contradicts ALERT_SPEC §1.4 — the user's own
actions outrank the policy — and FR-I7's "never more than 6 in any mode", which is a
sentence about an hour of a person's life, not about a session.

`sessionCount`, `repeatsByEpisode` and `level` are per-session by definition and are right
to reset. The other three are not.

## The decision

**Two different answers, because the two things are different.**

### 1. The hourly cap is derived from the records that already exist

`InterventionRecord` already carries `createdAt` for every delivery. A count of the last
hour therefore needs no new field at all: at `session.start` the engine seeds
`policy.deliveredAt` from the records of the sessions that ended inside the last hour, and
`lastDeliveredAt` from the newest of them.

> **Correction, made during implementation.** This paragraph first read "…that ended inside
> the last hour, **plus the active one**". There is no active one: `start()` refuses with
> `invalid_state` when a session is running, so a successful start always begins from
> `null`. The clause was written for `session.start`'s `replace` option, which does not
> exist yet (D-056); when it lands, the session being replaced is one more id to read.
> Implementing the sentence as written was impossible, and the implementer said so rather
> than inventing a meaning for it.

Sessions are already indexed by `endedAt` (`INDEX_BY_ENDED_AT`), so this uses existing
indexes and needs **no schema bump and no migration**. Interventions are indexed by
`sessionId` only; adding a `createdAt` index would be a migration, and the sessions index
makes it unnecessary — an hour bounds the work to the handful of sessions that can have
ended within it.

Deriving rather than storing has a property worth stating: it is automatically correct
after a browser restart, a crash, or a `storage.local` that failed to open, because the
source of truth is the same durable record the summary counts. A stored mirror of a derived
number is one more thing that can disagree with itself.

### 2. The mute is persisted, because nothing can derive a user's intention

A mute is a choice, not an event, so there is nothing to reconstruct it from. It gets one
new `storage.local` key, `policy.quiet`, holding `{ mutedUntil: number }` and nothing else.

- **Absence is the default** (not muted), so an install or a wiped key needs no migration
  and the schema version does not move.
- It is validated like every other stored value, and a value that fails validation is
  treated as absent rather than trusted — a corrupt quiet must not be able to silence the
  product forever.
- **Only a timed mute carries.** `mutedUntil` from "mute for the rest of this session"
  (`minutes: -1`) is pinned to *that* session's end, and that session is over: carrying it
  into the next one would apply a decision the user made about something that no longer
  exists. A timed mute — 15 minutes, an hour — is about the clock, and the clock does not
  care which session is running. `session.start` therefore reads `policy.quiet` and keeps
  it only while `mutedUntil > now`; the write happens when the mute is set, not when the
  session ends, so a worker that dies between the two loses nothing.
- `deleteAll` clears it, and it joins `LOCAL_KEYS`. It holds one integer: no host, no title,
  no path, nothing that says what the user was doing.

## Alternatives rejected

1. **One `policy.carry` blob for both.** Simpler to write and wrong in the same way the old
   code was: it makes a derived number into stored state that can drift from the records it
   mirrors. The two values have different natures and get different homes.
2. **Put `mutedUntil` in `prefs`.** Preferences are settings the user manages; a mute is a
   transient runtime fact with an expiry. Mixing them would put a decaying timestamp in the
   object the options page edits and `deleteAll` restores to defaults.
3. **A `createdAt` index on interventions.** A schema bump and a migration for a query the
   `endedAt` index already answers within the only window that matters.
4. **Carry the `-1` mute too, re-pinned to the new session's end.** It silently converts a
   choice about one session into a choice about another. If someone wants the next session
   quiet as well, muting it is one click and is their decision to make.

## Consequences

- `AlertContext`/the policy are untouched: they still read `policy` off the state. All the
  new work is in the engine's `session.start` path and one new kv repo.
- The hourly cap now survives a stop/start **and** a browser restart, which it never did.
- A test can finally express "two sessions, one hour": the cap is a property of the hour.
- Two reads are added to `session.start`. It is already the slowest command in the product
  and is not on any hot path.
- **The cooldown stops being a per-session rule** (D-090). Seeding `lastDeliveredAt` is what
  does it, and this ADR failed to say so; ALERT_SPEC §5.1 said the opposite until Day 16.
  The carry is kept, because someone interrupted a minute ago should not be able to buy a
  fresh interruption by stopping and starting a session — the hole is the same shape as the
  cap's, and it was sitting right next to it.
- **A delivery whose session record was never written does not count toward the hour.**
  Deriving through the `endedAt` index can only see sessions that have an `endedAt`, so a
  crash, a corrupt active state ended with no summary, or a failed summary build leaves
  interventions orphaned and invisible to this query — `pruneOlderThan` already knows that
  state exists. This is inherent to "derive from the sessions index and add no new one", and
  it errs toward **more** interruption rather than less, which is the wrong direction for
  §1.1. Accepted for now, named rather than discovered later; a `createdAt` index would
  close it and costs a migration.
- Two new diag codes, `E_CARRY_READ_FAILED` and `E_QUIET_WRITE_FAILED`. Neither failure is
  allowed to fail the command it sits in: a session must still start when last hour's
  history will not load, and a mute that is already in force in persisted state must not be
  reported as failed because its carry-key write did not land.
