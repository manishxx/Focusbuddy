# Attention specification — v1.2 (Day 10)

**v1.2 (D-036)** applies the independent review: the focus tracker always sends a regain; the
startup absence close uses `lastSeenAt`; a new `absentSince` carries the absence clock, which
`attentionSince` was never the right quantity for; the gate's two questions are split so the
focus signal reaches the reducer while paused; a Day 09 record is migrated rather than destroyed;
and the pause interval can no longer overlap the open segment.

**v1.1 (D-035):** the engine fills both raw signals for `session.start` as well as `startup`, so a
session begun on an already-idle machine does not report `ACTIVE_INPUT`; a pause closes the open
segment and clears `current`, and returning to ACTIVE resolves once; the segment-boundary rule
cites DATA_MODEL §4, not ARCHITECTURE §12.

Scope: FR-M3, AC-19; ARCHITECTURE §5.1.1 (the `IdleChanged` and `FocusChanged` rows), §13 V5 and V7;
DATA_MODEL §4 (a new segment on each context **or attention** change) and invariant 6; SECURITY A7 / D-016 (anti-covert-monitoring).

Day 09 left `focusChanged(false)` with nowhere to send its event and `BROWSER_UNFOCUSED`
unreachable from any input. This closes both, and makes idle time reportable (AC-19).

Related: [OBSERVATION_SPEC.md](OBSERVATION_SPEC.md), [ARCHITECTURE.md](ARCHITECTURE.md) §5.1.1,
[DATA_MODEL.md](DATA_MODEL.md) §2.

## 1. Principles

1. **Idle is never distraction** (D-006). Attention suspends evidence; it never accuses.
2. **Attention is derived from two independent raw signals**, never guessed from one.
3. **A person away from the machine is not a person being watched** (D-016): absence still
   auto-pauses and still asks before resuming.
4. **No new permission, no polling.** `chrome.idle` and `chrome.windows.onFocusChanged` only.

## 2. The two raw signals and the derived state

`chrome.idle` and window focus are orthogonal: the browser can be unfocused while the user types
in another app (idle says `active`), and the screen can lock while Chrome holds focus. Deriving
`attention` from whichever event arrived last is therefore wrong — v0 of this design did that and
would have reported `ACTIVE_INPUT` for a locked screen the moment focus returned.

`ActiveState` gains the two raw signals (DATA_MODEL v1.6):

```ts
idleState: "active" | "idle" | "locked";   // last value from chrome.idle
browserFocused: boolean;                   // last debounced value from windows.onFocusChanged
```

`attention` stays stored, because segments carry it, but it is now **derived**, by severity:

| Condition | `attention` |
|---|---|
| `idleState === "locked"` | `LOCKED` |
| `idleState === "idle"` | `IDLE` |
| `!browserFocused` | `BROWSER_UNFOCUSED` |
| otherwise | `ACTIVE_INPUT` |

Most severe wins. A locked screen outranks an unfocused window, and both outrank "the user is
typing somewhere". `attentionSince` moves only when the derived value changes, so flapping in a
raw signal that does not change the derived value costs nothing.

### 2.1 Defaults and startup

A session **reads both signals when it starts**, the same way startup reconciliation does
(D-035). `chrome.idle.onStateChanged` fires only on a transition, and a profile that has received
no input is already idle, so defaulting to `{active, true}` meant a session begun on an idle
machine reported `ACTIVE_INPUT` until the next transition — and Day 12 would have counted those
minutes as focused. `{ idleState: "active", browserFocused: true }` remains the fallback when the
read fails: a failed read must not block a session start. Startup reconciliation re-reads both: `chrome.idle.queryState(idleThresholdSec)` and
`chrome.windows.getLastFocused().focused`. The Day 07 lesson stands — the AC-02 test failed on
the reviewer's idle machine precisely because it asserted `ACTIVE_INPUT` instead of asking
Chrome — so **no test may assume the machine is in use**: compare against `queryState`.

## 3. Events

| Source | Input | Time |
|---|---|---|
| `chrome.idle.onStateChanged` | `{ kind: "idle", state, at }` (exists) | `idle` is back-dated by `idleThresholdSec` (D-023); `locked` and `active` are not — Chrome reports those at once |
| `chrome.windows.onFocusChanged` | **new** `{ kind: "focus", focused, at }` | the debounced moment (§3.1) |

`chrome.idle.setDetectionInterval` is re-applied on every SW evaluation (V5: not observable, so
it is simply re-set) from `prefs.idleThresholdSec`.

### 3.1 The 2 s debounce (V7)

`WINDOW_ID_NONE` may fire briefly when the side panel, a notification or a dialog takes focus;
whether it does is owner check M20, still unverified. Until then:

- `focused → false` is held for **2,000 ms**. Focus regained inside that window cancels it
  entirely: no input, no segment, no `attentionSince` move.
- `focused → true` is sent **immediately**, and cancels any pending unfocus.
- The debounce lives in the shell (`src/shell/observation/attention.ts`), so the reducer stays
  a pure function of events it is given, and the timer is injectable for tests. The input is
  stamped at the **confirmed** moment, so a `BROWSER_UNFOCUSED` segment deliberately starts 2 s
  after focus was lost (review N3).
- A regain is **always** submitted, never suppressed as redundant. The tracker's idea of what it
  last reported is per-SW-evaluation, so suppressing a regain against it swallowed the event for
  ever after any restart while Chrome was unfocused, and every later segment was stamped
  `BROWSER_UNFOCUSED` (review C1). The reducer dedupes instead: an unchanged derivation returns
  the identical state and writes nothing.
- **Attention is gated on a session existing, not on recording.** The gate answers two questions:
  `recording` (ACTIVE only) gates observation, and `sessionPresent` (ACTIVE, PAUSED or ON_BREAK)
  gates attention. v1.1 gated both on `recording`, so the focus signal never reached the reducer
  while paused and the reducer's handling of it was dead code (review M3). AC-20 is about doing no
  work when there is no session, and that is unchanged.
- The resolver's existing `focusChanged(false)` keeps stopping resolution at once; only the
  *reducer input* is debounced. Observation and attention must not be coupled: losing focus
  should stop observing immediately and report absence only once it is real.

## 4. Segments (AC-19)

DATA_MODEL §4 requires a new segment on an attention change as well as a context change, so
idle time is reported separately. (v1.0 of this spec cited ARCHITECTURE §12 three times, which is
the testing strategy — the implementer caught the wrong pointer.) The reducer's `observation()` branch already closes and opens
segments; attention now does the same:

- A derived-attention change with an open segment → `CloseSegment` for it, then `AppendSegment`
  for a new one with the same `host`, `class` and `reason` and the **new** `attention`.
- `current.segmentSeq` and `segSeq` follow the same cap rule as observations (D-032): at
  `SEGMENT_CAP - 1` the change is absorbed into the held row.
- With no open segment (no observation yet this session) nothing is written; the attention
  change is still stored, and the next observation opens its segment with the current value.
- An attention change while PAUSED or ON_BREAK writes no segment: a paused session records
  nothing (OBSERVATION_SPEC §2.2). The raw signals are still kept current — they are facts about
  the device, not a record of activity — but nothing is written and no auto-pause rule runs.
- **A browser-closed gap closes the open segment at `lastSeenAt`**, never at `now` (ARCHITECTURE
  §4 step 6). v1.1 closed it at `now`, so a 40-minute gap in which Chrome was not running was
  credited to one host *and* counted in `awayMs` (review C2). Both gap branches close the row,
  including the one under 10 minutes, which never implemented step 6 at all.
- **The pause interval's `from` is floored at the open segment's `since`**, so the raw and session
  tiers can never overlap, while the absence clock itself may still be back-dated (review N2).
- **Entering PAUSED or ON_BREAK closes the open segment and clears `current`** (D-035). Paused
  time is not attributable to a host, and a row spanning an absence is the wrong record to hand
  the summary. Returning to ACTIVE resolves once, as the transition to ACTIVE has done since
  D-032, so the new segment is whatever the user is looking at now — which after a break may not
  be where they were before it.

This is the first time `Segment.attention` takes a value other than the one it was opened with,
so the summary can finally separate idle, locked and unfocused minutes from focused ones. Day 12
consumes it; Day 10 only records it.

## 5. Auto-pause (existing, unchanged)

LOCKED ≥ 10 min or IDLE ≥ 30 min from **`absentSince`** → PAUSED with
`{kind: "auto_absent", from: absentSince}`, floored at the open segment's `since` so the raw and
session tiers cannot overlap (v1.2; v1.0 and v1.1 said `attentionSince` here, which is the stale
line the implementer caught — `attentionSince` is not the absence clock, see §2), `awaitingContinue`, and the "Continue your
session?" notification once on return (D-016, D-021, AC-32). Two points that the derived model
makes explicit:

- The rule reads `attention`, the derived value, so an unfocused window never counts toward the
  idle or locked clock. Leaving Chrome to work in another app for an hour is not an absence.
- `BROWSER_UNFOCUSED` has **no** auto-pause rule of its own. The user is at the machine, and it
  clears `absentSince`.
- **A startup that finds the user back asks them to continue.** D-023 showed the "Continue your
  session?" notification at startup only when that startup itself decided the auto-pause. If the
  machine is already active, there is no further `idle → active` transition to come, so a session
  paused for absence would sit paused for ever with no prompt (review N1). Any PAUSED,
  `awaitingContinue` session whose startup re-read reports `idleState: "active"` now shows the
  prompt, once.

## 6. What this does not do

- The drift accumulator's "freeze, don't reset" rule (ARCHITECTURE §5.4) is **Day 12**. Day 10
  records attention; nothing consumes it to suspend evidence yet, because there is no evidence
  to suspend until the classifier (Day 11) exists.
- No intervention logic (Day 15).
- Real screen locking cannot be scripted. `LOCKED` is unit-tested and stays an owner check.

## 7. Acceptance

| AC | How it is proven |
|---|---|
| AC-19 | Unit: each derived transition writes exactly one closed and one open segment, with the right `attention`, and the idle ones are distinguishable in the store. **Deterministic e2e**: the dependable lever is the **startup re-read after a scripted SW restart**, because `chrome.idle` is system-wide and `onStateChanged` needs a transition that a never-touched profile never makes (D-035). `idle.setDetectionInterval(15)` and a bounded wait for a real `onStateChanged` are kept, and asserted only when one fires. Every assertion compares the store against `chrome.idle.queryState`, in both directions, so neither an idle nor a busy machine can break it (the Day 07 F1 lesson) |
| V7 / M20 | The debounce is unit-tested with an injected timer; whether `WINDOW_ID_NONE` really flaps stays owner check M20 |
| FR-M3 | `setDetectionInterval` is re-applied per SW evaluation from preferences, and the threshold is clamped to Chrome's 15 s minimum |
