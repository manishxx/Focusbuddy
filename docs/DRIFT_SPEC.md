# Drift evaluator and session summary — v1.0 (Day 12)

Implements ARCHITECTURE §5.4 (hysteresis), the recovery half of §5.6, FR-C6, FR-H3, FR-R1, AC-07,
AC-14, AC-19 and AC-23. The classifier (Day 11) says what a page *is*; this day decides what to make
of a run of them, and what the session is told about itself at the end.

## 1. Principles

1. **Noticing drift is not the same as interrupting.** Day 12 produces drift phases, episodes and
   recovery events and **fires nothing**. The intervention policy is Day 15 (FR-I), and until it
   exists the only visible consequence of DRIFTED is the badge and the panel.
2. **A brief peek is not drift.** AC-23 is the acceptance test for the whole design: a 10 s look at
   an irrelevant tab, or flipping every 15 s, must come to nothing.
3. **Absence is not distraction** (D-006). Idle, locked, unfocused, a placeholder title and an
   excluded page all *pause* the accumulator rather than feeding it.
4. **The summary must never tell someone they did nothing.** See §6, which is the one part of this
   day with an ethical requirement rather than a numerical one.
5. **Every number in the summary comes from a record, not a counter in memory**, except the two
   counters §5 defines, which exist because the records they would be derived from are purged.

## 2. The accumulator

`drift.accumulatedMs` means **time accumulated toward the current phase's threshold**: irrelevant
time in `DRIFT_PENDING`, relevant time in `RECOVERING`. It is meaningless in `ON_TASK` and `DRIFTED`,
where it is held at 0 and at its crossing value respectively. One field, two phases, documented here
because the alternative is a second field in a persisted record.

**Settle before you decide.** Every evaluation — an observation, an attention change, a tick, a
pause, a break, an end — first adds the time elapsed since `drift.since` to the accumulator *if the
context it is leaving counted*, then applies the new context. The context that was leaving is
`state.current.class` together with `state.attention`; both are already on the state, and neither
may be re-derived from anything else.

Counting rules, evaluated on the context being left:

| Leaving context | Effect on the accumulator |
|---|---|
| `LIKELY_IRRELEVANT` with `attention === "ACTIVE_INPUT"` | adds to it in `DRIFT_PENDING`; in `RECOVERING` it ends recovery (back to `DRIFTED`) |
| `RELEVANT` with `attention === "ACTIVE_INPUT"` | resets it to 0 and returns `DRIFT_PENDING` to `ON_TASK`; adds to it in `RECOVERING` |
| `UNCERTAIN`, `EXCLUDED`, a placeholder title | pauses it — neither adds nor resets |
| any class with `attention !== "ACTIVE_INPUT"` | pauses it |
| no open context at all (`current` absent) | pauses it |

**The recovery timer pauses on suspended attention too.** ARCHITECTURE does not say so; this spec
decides it. Someone who walked away in the middle of RECOVERING has not come back to work, and
crediting their absence as recovery would announce a recovery to an empty chair.

## 3. The phases

Exactly ARCHITECTURE §5.4's machine, with the thresholds from preferences
(`driftThresholdSec` default 90, `recoverySec` default 20).

- `ON_TASK → DRIFT_PENDING` when LIKELY_IRRELEVANT is observed under ACTIVE_INPUT. UNCERTAIN never
  starts it (D-004).
- `DRIFT_PENDING → ON_TASK` on RELEVANT, accumulator to 0.
- `DRIFT_PENDING → DRIFTED` when the accumulator reaches the threshold. **Opens an episode**:
  `episodeId` from `ctx.newId()`, and `driftEpisodes` increments.
- `DRIFTED → RECOVERING` on RELEVANT, accumulator to 0.
- `RECOVERING → DRIFTED` on LIKELY_IRRELEVANT. The episode is the **same** episode: coming back for
  ten seconds and leaving again is one drift, not two.
- `RECOVERING → ON_TASK` when the accumulator reaches `recoverySec`. **Closes the episode**,
  `recoveries` increments, and a recovery event is emitted (§4).
- Pause, break, resume and session end close the episode and return to `ON_TASK` (§5.4), after
  settling the accumulator at the transition's own time, never at `now`.

A threshold is crossed by a tick as often as by an observation, so the tick path and the observation
path must reach the same state for the same elapsed time. Both go through one function; the
acceptance table names a test for exactly that.

## 4. The recovery event

`RECOVERING → ON_TASK` emits an effect carrying the session id and the episode id. The **text** is
assembled in the shell, in the order FR-R1 fixes: the next-step note → the last RELEVANT tab's
**live** title, read with `tabs.get(lastRelevant.tabId)` at that moment and never stored → the
objective. A tab that has gone away falls through to the next source. The template comes from the
reviewed message bank; nothing here composes user-facing prose in code.

Day 12 **shows** the recovery acknowledgement through the badge, the panel and the existing
notification channel only. No escalation, no overlay, no sound: those belong to the policy engine.

## 5. The two counters

`driftEpisodes` and `recoveries` live on `ActiveState` and are **optional**, with absent read as 0.
That is deliberate: a record written by the Day 11 build must stay valid, so there is no required
field to migrate and no live session to destroy. This is D-036's M4 answered in the design rather
than in review.

They are counters rather than derived values because the records that would yield them — segments —
are purged when the summary is committed, and an episode is not a property of any one segment.

## 6. The summary

Built in `src/core/session/summary.ts` from the session's own times **and the segments**, which the
builder now reads. Minutes are whole minutes, rounded.

| Field | From |
|---|---|
| `focusedMin` | segment time with class RELEVANT |
| `driftMin` | class LIKELY_IRRELEVANT |
| `uncertainMin` | class UNCERTAIN |
| `excludedMin` | class EXCLUDED |
| `idleMin` | segment time whose `attention` is `IDLE` or `LOCKED`, counted **instead of** its class bucket |
| `awayMin` | unchanged: `awayMs` plus `auto_absent` pause time |
| `breakMin` | unchanged: `break` pause time |
| `driftEpisodes`, `recoveries` | the §5 counters |
| `interventions`, `responses` | 0 and `{}` until Day 15 |
| `relevantHosts` | the top 10 RELEVANT hosts by minutes, hosts only |
| `otherMinutes` | all remaining recorded minutes |

`BROWSER_UNFOCUSED` is **not** idle time: the user is at the machine, so that time stays in its class
bucket. AC-19 asks for idle to be reported separately, and that is what `idleMin` is.

**ENDING must close the open segment** at `ending.endedAt`, before the summary reads the segments.
`endingEffects` does not do this today, so the final stretch of every session — the part the user was
doing when the timer went off — is missing from its own summary. Close it the way the pause routes
do, at the transition's own time and never at `now` (the Day 10 C2 shape).

### 6.1 The summary must never say the user did nothing

If someone's own task is sensitive — their health, their money, a legal matter, a job search — then
by design every page they visit is EXCLUDED, `focusedMin` is 0 and `relevantHosts` is empty. A
summary that reads "0 minutes focused" is both false and unkind, and it is aimed at precisely the
person the exclusion list exists to protect.

So: when `excludedMin` is at least a fifth of recorded time, the summary's own wording must say that
the time was spent on sites Focus Buddy **deliberately does not record**, not that nothing happened.
Day 12 ships (a) `excludedMin` computed correctly, (b) the message-bank entries for that case, and
(c) an extension of the existing banned-phrase lint so that "you did nothing", "no activity",
"nothing recorded", "unproductive", "wasted" and their obvious variants fail the build. The UI that
renders it is Day 13; the wording and the lint are this day's, because the lint is what stops a later
day writing the cruel sentence by accident.

FR-H3 still holds in full: no scores, no grades, no streaks, and recoveries are framed positively.

## 7. Not this day
- **No interventions.** No ladder, no cooldowns, no caps, no quiet hours (Day 15).
- **No UI.** The panel and the summary screen are Day 13.
- **No AI phrasing** of the recovery reminder (FR-R3, P2, and D-003 stands).
- **No "return to last relevant tab" button** (FR-R2, P1, Day 13).

## 8. Acceptance

| AC | Check |
|---|---|
| AC-23 | A 10 s peek does not reach DRIFTED; flipping relevant/irrelevant every 15 s for 10 minutes never does |
| FR-C6 | The 90 s threshold is reached only by ACTIVE_INPUT LIKELY_IRRELEVANT time; a placeholder, an excluded page, UNCERTAIN and idle each pause it, proven one at a time |
| — | The tick path and the observation path reach the same state for the same elapsed time |
| AC-07 | Recovery after ≥ 20 s of continuous RELEVANT emits the event, using the next-step note when present |
| — | Suspended attention pauses the recovery timer, and no recovery is announced for an absence |
| AC-14 | The summary shows planned, actual and focused time and the episode count, all from segments |
| AC-19 | Idle and locked segment time appears in `idleMin` and not in a class bucket |
| §6 | The final open segment is in the summary, closed at `endedAt` |
| §6.1 | A session whose pages are all EXCLUDED produces a summary that says so, and the lint rejects the banned phrasings |
| D-028 | No title, path or query reaches a `SessionRecord`; the recovery title is read live and never stored |
