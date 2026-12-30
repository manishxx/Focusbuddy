# INTEGRATION_SPEC — Day 14, the full scripted study session

Status: v1.0, Day 14 Session A (architect).
Scope: the roadmap's Day 14 row — "Integration: panel ↔ session ↔ monitor, full scripted
study session" — and AC-10 (PRD §Acceptance), network silence across that session.

## 0. What Day 14 is, and what it is not

Two repo notes (`TASK_BOARD.md` "Day 14: wire `src/shell/adapters/inject.ts` into the SW
with the overlay bundle" and `OBSERVATION_SPEC.md` §AC table "AC-10 | Deferred to Day 14
with the overlay bundle") disagree with `30_DAY_ROADMAP.md`, whose Day 14 row is the
integration review and whose **Day 16** row is the content-script overlay.

Ruling (D-058): the roadmap is the day definition. Day 14 does the integration review and
the scripted study session, and makes AC-10 real for **every context that exists today**.
The overlay bundle and the injection wiring move to Day 16, where the overlay they inject
lives; AC-10's own wording asks for "a full scripted session", not for an overlay, and the
content-script context cannot be covered before a content script exists. Both stale notes
are corrected rather than quietly satisfied.

So AC-10 after Day 14 is: **TESTED for the service worker, every extension page and the
offscreen document, across a full scripted study session. The content-script context is
recorded as not yet covered, because there is no content script.** F-024 therefore reaches
`TESTED` with that limit written into the registry, not `DONE`.

## 1. The integration seams

Each of these is crossed by unit tests on either side and by no test end to end. The
study session must cross all of them in one browser, in one session, in order.

| S | Seam | Why it is a seam |
|---|---|---|
| S1 | panel → router → engine → storage | The panel's `send()` builds the envelope; §2 sender validation and §1 envelope validation have only ever seen hand-built messages |
| S2 | engine → `ui.snapshot` → panel render | The panel is a pure reader; nothing has ever checked that what the engine publishes is what the panel draws |
| S3 | monitor → engine → snapshot `status` | `statusOf` is unit-tested on hand-built state; no test drives a real tab switch to a real status line |
| S4 | drift accumulator ← real observation | The evaluator is unit-tested with synthetic segments. Nothing has fed it real `chrome.tabs` events |
| S5 | pause/break → the clock the panel shows | D-055 and the Day 13 `endsAt` fault both live here |
| S6 | session end → summary → `lastSummaryId` | The summary is computed from real segments for the first time |
| S7 | every context ↔ the network | AC-10 |

## 2. The script

One Chrome, one profile, one session, real clock, **no time stubbing inside the
extension**: the engine reads `systemClock` and the reducer's own elapsed-time guards must
stay honest. Thresholds are lowered to their legal floors through a direct preferences
write before the session starts (`driftThresholdSec` 60, `recoveryThresholdSec` 10 —
`validate.ts` §prefs rejects anything lower), and the write is read back through
`prefs.get` so a rejected write fails the run instead of silently leaving 90 s in place.

Pages come from a local HTTP server on 127.0.0.1 with `*.localhost` hosts, as in
`observation.mjs`. A "relevant" host is one the task's parsed draft names; an
"irrelevant" host is one the classifier scores `LIKELY_IRRELEVANT`.

| # | Step | Driven by | Asserted |
|---|---|---|---|
| 1 | Open the panel with no session | page `goto` | `h1` is the empty state's heading; snapshot `session` is null (S2) |
| 2 | `parse.intent` on a real sentence | panel `send` | A draft with the task label, planned minutes and mode (S1) |
| 3 | `session.start` with that draft | panel `send` | Reply ok; the panel's `h1` and task line now show the session; `ui.snapshot.session.state` is ACTIVE (S1, S2) |
| 4 | Sit on the relevant tab | tab create | Exactly one segment, class RELEVANT; panel status line is "on task" (S3) |
| 5 | Switch to the irrelevant tab and stay past the drift floor | tab create + real wait | `drift.phase` reaches DRIFT_PENDING then DRIFTED; the panel's status line changes to the drifted row and the hidden `role="status"` region carries its words (S3, S4) |
| 6 | Return to the relevant tab, stay past the recovery floor | tab activate + real wait | RECOVERING then ON_TASK; one recovery event; the episode is closed (S4) |
| 7 | `session.pause`, wait, **force a republish**, read both | panel `send` + wait | The published `endsAt` and `pausedAt` are unchanged across the wait **and across a forced republish** (S5). **Amended (D-065): reading the snapshot twice across a stopped clock proves nothing** — §6 publishes only when the content changes, so a frozen clock republishes nothing and both reads return the identical stored object, which is a comparison with itself. Send one command the reducer answers with `PublishSnapshot` and which changes no other field — `session.updateNote` with the objective the session already has — and assert its reply was `ok` as part of the check, or a refusal silently restores the self-comparison. The rendered text is asserted too, but as what the user sees, not as independent proof: `useMinuteTick(undefined)` schedules nothing while paused, so it would not move even with a broken rule |
| 8 | `session.resume` | panel `send` | ACTIVE again; the pause is closed |
| 9 | `break.start`, wait, **force a republish**, read the snapshot | panel `send` + wait | Same as step 7, by the same rule (S5, D-055). **Amended (D-060): read from the snapshot, not the screen** — `BreakView` renders only the break's end time and has no remaining-time element, so nothing on screen could be asserted to have not moved. **Amended (D-065): forced republish, as step 7.** This is the step that discriminates: with `endsAt()` reverted to `now + remaining`, the rebuilt snapshot carries an `endsAt` 20 s later, the key differs, it publishes, and the check fails — verified as a negative control, where it was the only one of 64 to fail. `pausedAt`'s presence stays a separate, one-sided assertion, plus the break line's own text |
| 10 | `break.end` | panel `send` | ACTIVE; the break pause is closed |
| 11 | `session.extend` by 5 | panel `send` | Remaining time grows by exactly five minutes. **Amended (D-060): `endsAt` before vs after, not the pair** — the break ended at step 10, so the session is ACTIVE and no `pausedAt` is published. Still clock-free: an ACTIVE session's `endsAt` is `startedAt + total + Σ closed pauses` and does not move with `now` |
| 12 | `session.stop` | panel `send` | `session` is null; `lastSummaryId` is set; the stored summary's focused time is > 0 and its drift episode count is 1 (S6) |
| 13 | Privacy scan of every store | page evaluate | No title, no URL path and no host of any visited page appears anywhere outside the segment `host` field the data model allows |
| 14 | Network | CDP, the whole run | Zero requests from any extension context to anything but `chrome-extension://<id>/` and `data:` (S7, AC-10) |

Step 14's observation is attached the way `smoke.mjs` does it — browser-level
`Target.setAutoAttach` with `waitForDebuggerOnStart`, so the service worker is observed
before its first line runs — and carries the same positive controls, so a run that
observes nothing because the observer broke fails instead of passing.

## 3. The D-055 fix, which this day must land first

`buildSnapshot` sets `endsAt = endsAt(s, at)`. `endsAt()` freezes the value at
`open.from + remaining` only for `PAUSED`. `ON_BREAK` also holds an open pause (the
reducer pushes `{from, kind: "break"}`), so its remaining time is frozen in fact, but its
`endsAt` is published as `at + remaining` — and because the snapshot is republished only
when its content changes, a reader computing `endsAt − now` watches the session's
remaining time fall by a minute a minute through a break that is not spending it.

The Day 13 panel repaired the `PAUSED` half locally with `endsAt − pausedAt`. The
`ON_BREAK` half could not be repaired there, because the snapshot carries no `pausedAt`
for it.

Fix, in the builder and in `endsAt()`, not in a view:

1. `endsAt(s, now)` freezes on the open pause whenever one exists, whatever the state —
   the condition becomes the open pause, not `state === "PAUSED"`.
2. `buildSnapshot` emits `pausedAt: open.from` for `ON_BREAK` as well as `PAUSED`.

Then `endsAt − pausedAt` is the frozen remainder in both states, by one rule, and the
panel's `remainingMsOf` drops its state test. `pausedAt` keeps its documented meaning —
the moment the session clock stopped — which is what a break is; `breakEndsAt` stays the
separate fact of when the break itself is over. API_CONTRACTS §6 is amended to say so.

## 4. Acceptance

* `npm run e2e:study` exits 0 with every check passing, twice in a row.
* `npm run ci` exits 0, coverage unchanged or better.
* The D-055 fix has unit tests for both states, including the boundary where a break is
  entered and the snapshot is read later with no republish between.
* No new runtime dependency; nothing in `src/` learns about the harness.
* Failure is loud: a step that cannot be driven in headless Chrome is **skipped
  explicitly and reported as a skip**, never silently passed. Known headless limits from
  `observation.mjs` (no window manager, no incognito access) apply here too.
