# Bug tracker

| ID | Found (day) | Severity | Summary | Component | Status | Fix commit |
|---|---|---|---|---|---|---|
| B-001 | 13 | S2 | **`endsAt` was not frozen while PAUSED, and ON_BREAK could not be repaired from the snapshot at all.** A panel left open across a ten-minute pause showed "15 min left" on a session frozen at 25. Found by rendering the panel against a moving clock, not by reading the code. | core/session (time, snapshot), ui/sidepanel | FIXED Day 14 (D-055): `endsAt()` freezes on the open pause whatever the state; `pausedAt` is published for ON_BREAK too | Day 14 commit |
| B-002 | 14 | S2 | **A drift the user could not see.** The engine reached `DRIFTED` while `ui.snapshot` still said `on_task`; `observation()` and `tick()` never emitted `PublishSnapshot`. The badge was no consolation — `present.ts` has no drift branch — so nothing visible changed anywhere. | core/session/reducer | FIXED Day 14 (D-061) | Day 14 commit |
| B-003 | 14 | **S1** | **The recovery notification deadlocked the engine's serial queue.** After a drift recovery every panel command went unanswered for the life of the worker: the `ShowRecovery` title gate read the observe context, which re-entered the queue the effect was already executing inside. The recovery notification itself never fired either. | shell/sw.ts, shell/engine | FIXED Day 14 (D-062) | Day 14 commit |
| B-004 | 14 | S3 | **An ACTIVE session with an open pause was accepted by the stored-data validator**, and after B-001's fix its `endsAt` fell in the past, so the `fb.sessionEnd` re-arm woke the worker in a loop. Unreachable through the reducer; reachable through a bad migration or a hand-edited profile. | core/storage/validate | FIXED Day 14 (D-059) | Day 14 commit |
| B-005 | 14 | S3 | **A preferences read in flight across a write cached the pre-write value for a further 30 s**, defeating m7. Reachable only once D-062 took that read off the engine queue; latent until the Day 20 settings page. Found by the independent review. | shell/observation/context | FIXED Day 14 (D-064) | Day 14 commit |
| B-006 | 14 | S3 | **A flaky unit test, not a product fault.** `clock.test.tsx`'s m11 case asserted `vi.getTimerCount()` immediately after a `waitFor`; `waitFor` drives the fake clock itself, so a poll can land between the minute timer firing and the effect re-arming the next one. Failed once in five full-suite runs, never in five isolated runs. A test that fails for no reason costs more than it proves. | tests/unit/ui | FIXED Day 14 (D-066): the count is asserted inside the `waitFor`; the terminal count of 0 stays immediate | Day 14 commit |
| B-007 | 15 | S1 | **A check-in the user really saw could reset every fatigue limit.** The worker dying between Chrome being asked for the notification and the `confirm` landing left a `pending` that startup dropped uncounted, so the cooldown, both caps and the episode's repeat count all stood at zero and the next tick interrupted the user again within 30 s. Found by the independent reviewer, not by any test — and the e2e written to prove the restart rule ran this exact sequence and treated the second delivery as its pass condition. Fixed by settling a survivor on `pending.attemptedAt`: asked-for counts, never-reached does not (D-080). | FIXED |
| B-008 | 15 | S2 | **"Mute for the rest of this session" ended early after an extension.** `mutedUntil` was computed from the session's end at mute time, so extending the session left the last stretch unmuted — and the comment above the line claimed the opposite. Breaks BR-7 and §1.4, the rule that the user's own choices outrank the policy (D-082b). | FIXED |
| B-009 | 15 | S2 | **A notification Chrome had blocked was recorded as shown.** Chrome resolves `create` with an id even when the extension's notifications are denied, and the adapter trusted the id, so the delivery counted and `deliveredVia` claimed the notification channel — meaning the user who most needs the `notifications_unavailable` notice was the one who never got it. The spec had named this cause since v1.0 and `getPermissionLevel` appeared nowhere in the product (D-082d). | FIXED |
| B-010 | 15 | S2 | **The summary reported "0 check-ins" when it could not read them.** A failed interventions read returned an empty list under a comment asserting that it must not silently report none, and a unit test pinned the untruth as expected behaviour. Same family as D-075, found one day later (D-082c). | FIXED |
| B-011 | 15 | S3 | **The stored `InterventionRecord` named the badge as a channel that carried a refused check-in.** The `failed` branch emits no `show()`, so the badge never changed — and D-077's reasoning leaned on the claim that it had (D-082a). | FIXED |
| B-012 | 15 | S3 | **The notification's second button did nothing at all.** "This is relevant" was offered, `respond` answered `not_implemented`, the service worker discarded that answer, and a notification button has nowhere to show an error. The panel greys the same action out. Found by the first real click of either button in a browser (D-078). | FIXED |
| B-013 | 15 | S3 | **A check-in stopped being answerable once its worker died.** The click handler resolved the intervention in memory, so a notification still on screen after a restart ignored the user's press (D-079). | OPEN |
| B-014 | 15 | S2 | **`session.start` clears the hourly cap and the mute.** `policy` is rebuilt from scratch on every start, so stop-and-restart buys a free check-in, and a 60-minute mute is discarded by starting a new session. The hourly cap is a limit about the hour and the mute is the user's own choice; neither belongs to a session. **Deferred to Day 16 by decision, not oversight** — the fix needs a persisted cross-session field, which is a data-model approval gate (D-081). | OPEN |
| B-015 | 16 | S2 | **The user whose overlay was refused is told about the sound instead.** `ladderNotice` tests the sound branch first, and no shipped build has a sound, so the sentence is always the one about a channel the user cannot do anything about — and `overlay_disabled` is unreachable in every build, which made D-096 inert on the day it was ruled. Found by the independent reviewer with a probe; verified by the architect (`"sound"` exists nowhere in `src/` outside `RUNG_CHANNELS[2]`). | shell/engine | FIXED | uncommitted |
| B-016 | 16 | S2 | **A refused overlay response destroyed the live nonce, losing both the answer and the dismissal.** `takeResponse` called `forget()` before validating, so any refused message consumed the record. Reachable through a late-firing alarm: the user presses a live button, the response is refused, the record is eaten, and the TTL then records no dismissal either, so the intervention settles with neither. Demonstrated by the independent reviewer; the ordering verified by the architect. | shell/adapters | FIXED | uncommitted |
| B-017 | 16 | S3 | **The navigation race records a nondeterministic outcome.** OVERLAY_SPEC §8.5 and API_CONTRACTS §4 say a document that navigates between the two injection calls becomes `dismissed`. Call 2 fails correctly and leaves no stale record, but nothing writes the outcome: the refusal becomes a diag code, and `overlayTabGone` catches the same navigation only inside a narrow window. Nondeterministic is worse than either answer consistently. | shell/engine | FIXED | uncommitted |
| B-018 | 16 | S4 | **A refused alarm loses the overlay's TTL with no trace.** `arm()` swallows the failure, which correctly costs the self-dismissal rather than the overlay — but leaves an overlay with no TTL at all, the exact case the TTL exists to close, failing silently while every other best-effort swallow in this day's code pushes a diag code. | shell/adapters | FIXED | uncommitted |
| B-019 | 16 | S3 | **`permissions.onRemoved` can switch the user's overlay preference off for no reason.** The handler asks about `lastObservation?.host ?? ""`, which is `null` with no session running and after every worker restart, so the guard reads false and the preference is cleared even while the user still holds the pattern. A user who narrows site access for one site while no session is running would lose the feature and need the whole gesture flow back. **Reasoned, not demonstrated** — `sw.ts` cannot be imported under vitest. Settling it needs the handler extracted the way `overlayLifecycle` was, or an owner check in a real browser. **Widened on Day 17 (D-132), and the mechanism changed:** B-024's fix makes `sessionEnded()` clear `lastObservation`, so `refresh()` calls `refreshHostGrant("")` and `hostAllowed()` is false after **any** session ends — not only with no session running or after a restart. Before D-110 a live worker kept the observation across a session end and the guard usually held. `channel-facts.test.ts:311-318` now asserts that false state directly, with nothing joining it to the handler that reads it. Day 18 (D17-B9) starts from this mechanism, not the Day 16 one. | shell/sw | NOT_STARTED | — |
| B-020 | 16 | S3 | **No test anywhere dispatches an event the overlay acts on.** The accepting half of the `isTrusted` tests calls the handler directly (honestly documented, and jsdom genuinely cannot do better), and the rejecting half is real dispatch. But the structure tests and the behaviour tests never meet, so a button whose listener was attached to the wrong node would pass every assertion in the file. AC-05's "a button clicked during the countdown works" currently rests on a direct function call, and §8.4 is not a substitute that exists yet. | content | NOT_STARTED | — |
| B-021 | 16 | S1 | **The overlay is torn off the page within milliseconds of appearing, so nobody can answer it.** Measured in a real browser at 6 ms, 8 ms and 21 ms across three runs. The `confirm` that the `ShowOverlay` effect itself queues deletes `ActiveState.pending` (`src/core/session/reducer.ts:386`), the next state notification reaches `removeStale` (`src/shell/sw.ts:155`), and that guard keeps an overlay only while a level-3 `pending` stands — so the delivery destroys itself. `deliveredVia` still names `"overlay"`, so D-088's "it is a fact" stays true to the letter and useless to the user. AC-05's three interaction bullets are unreachable on the product path. Found by the e2e author, which read the mechanism before the run and then measured it; **mechanism verified line by line by the architect** before any fix was commissioned. Ruled as D-104, ADR-0011. | shell/adapters | IMPLEMENTED | `feat/day-16-overlay` |
| B-022 | 16 | S3 | **An overlay whose availability is undetermined is counted as unavailable.** `deliverableChannels()` can add `"overlay"` only from `lastObservation`, and the observation pipeline is gated on an ACTIVE session, so at `session.start` there is never an observation and the overlay is absent from the set for every Strict session whatever the user chose. `ladderCapped` is therefore true at every Strict session start. **Narrower than first reported (D-105):** the sentence the user sees today is `alert_channel_unavailable` and it is *true* — this build has no sound and that session's rung 2 really will arrive without one. The defect is the reason, not the words: a not-yet-determined channel is recorded as a missing one, which will mislead the moment Day 17 gives level 2 a real sound. | shell/sw | IMPLEMENTED | `feat/day-16-overlay` |
| B-023 | 16 | S2 | **After `data.deleteAll`, every IndexedDB write fails for the rest of that worker evaluation.** Observed in the e2e: two later sessions delivered and counted check-ins and showed notifications while writing **no** segments and **no** `InterventionRecord`s, with `E_FX_SEGMENT`, `E_FX_INTERVENTION` and `E_CARRY_READ_FAILED` in the diag. A user who deletes their data and keeps working records nothing until the worker is next evaluated, and the product tells them nothing. **Observed and reported, not isolated** — the e2e author was explicit that its file does not establish whether this is the intended cost of deleting the database or a defect, and did not dress it up as either. Not reproduced by the architect. | shell/storage | NOT_STARTED | — |

**Why B-021 and B-022 read `IMPLEMENTED` and not `FIXED`.** D-084 says a row moves to `FIXED` only
once the architect has run something that fails when the fix is reverted. The implementer ran four
negative controls and reported their real output, and the architect independently verified the
mechanism of both defects beforehand and four risk points in the fix afterwards. But the
**independent review (D16-C7) and the e2e re-run (D16-C8) never ran** — both agents hit a five-hour
account usage limit before delivering. For B-021 the e2e re-run is not optional evidence: the defect
was found by measuring the overlay's life on a real page, a unit test asserted the broken behaviour
for a whole day, and nothing but that measurement can show it is gone. `IMPLEMENTED` is the honest
status until then.
| B-024 | 16 | S3 | **B-022's fix only holds for the first session of a service-worker lifetime, and whether a Strict user is warned at all depends on whether their worker survived.** `lastObservation` has exactly one assignment in `sw.ts` (:269, in `submit()`) and is **never reset** — not at session end, not at `session.start`, not by `deleteAll`. So the premise written into the fix's own comment (:457–460), that "at `session.start` there is no observation and there cannot be one", is true of the first session in a worker and false of every one after it. Second session in a live worker: if the stale observation says the overlay was unavailable, `E_OVERLAY_CHANNEL_ABSENT` is recorded again on no fresh evidence — the exact diag B-022 removed; if it says available, `ladderCapped` is **false** (it asks about the top rung only, `alert.ts:312`), the whole session-start block is skipped, and the user is told **nothing** about the sound this build does not have. Same user, same build, same preferences, warned or not warned on worker survival alone. Found by the independent reviewer; **single assignment and absent reset verified by the architect**, as was `ladderCapped`'s top-rung-only semantics. Reviewer would not sign off for merge without this. | shell/sw | FIXED | uncommitted |
| B-025 | 16 | S3 | **A late TTL alarm lets a second intervention overwrite the first's pending record, so the first settles with no outcome at all.** The record is deleted by `takeResponse`, `remove()` or a wipe — never at `expiresAt` — so between expiry and a late alarm the old record still stands. Strict's cooldown floor is 3 min against a 2 min TTL, so an alarm more than ~60 s late puts a fresh level-3 decision inside that window, and `show()` has no guard against an existing record: it overwrites, `armTtl` re-points `showing` and the alarm, and the first intervention never gets its `ttlElapsed`. It ends with neither a `response` nor a `dismissed`, which is the one outcome D-092 exists to guarantee; the user may also briefly see two overlays stacked. **Residue of the ADR-0011 fix, not a regression** — before it, that intervention was torn off in 6–21 ms and recorded nothing either — but the window is new in kind, because the product now *promises* a dismissal here. Closely related to D-108, which signed off the same late-alarm window from the other side. | shell/adapters | NOT_STARTED | — |
| B-026 | 16 | S4 | **`showing` and the stored nonce record can drift, so the implementer's "cannot drift" claim is false as written.** Two paths. (1) `router.ts:353–354`: `takeResponse` consumes the record, then two early returns fire *before* `overlay.respond`, which is the only caller of `forget()` — record gone, `showing` still set, so `ttlElapsed` finds nothing and the intervention settles with no outcome. **Reachability is effectively nil**: the payload is minted by our own content script and always carries the matching id, so this needs a compromised extension context. (2) `deleteAll` calls `overlayAdapter.remove()` directly without `forget()` or clearing the alarm; harmless in effect. Reported because the claim should not stand unqualified, not because either path bites today. | shell/messaging | NOT_STARTED | — |
| B-027 | 16 | S4 | **`overlayTabGone` leaves the TTL alarm armed.** `sw.ts:564–570` calls `forget()`, `remove()` and `dismiss()` but never `alarms.clear(OVERLAY_TTL_ALARM)`. No live consequence — the alarm fires into an empty store, `ttlElapsed` finds no record, and a later `armTtl` replaces it by name. Recorded only because `removeStale`'s own comment states the rule this breaks ("leaving a timer running for something that no longer exists is how the harmless case becomes the other kind") and the other three removal paths all follow it. | shell/sw | NOT_STARTED | — |
| B-028 | 16 | S2 | **An intervention answered in the side panel left its overlay standing, because D-104's hook was wired to only one of the two responders.** `createResponder` is one implementation **instantiated twice**: `sw.ts:318` for the notification buttons, which got `onAnswered`, and `router.ts:204` for the side panel and the intervention page, which did not — `RouterDeps` had no such field and `createRouter` was passed none. **The surface ADR-0011 names first was the one surface the fix did not reach.** Measured in Chrome 159: the answer taken, recorded as `continue` 3 ms later, session still ACTIVE, and the overlay plus its nonce record still on the page 2.5 s on; it would stand asking an answered question for up to the full 2-minute TTL. The record is not corrupted — `recordDismissal` refuses a record that already carries a response (D-079) — so the harm is a live-looking full-page overlay outliving its answer, not a wrong outcome. Found by the e2e author, which read the two call sites rather than inferring from the symptom; **both instantiations verified by the architect**, as was the comment that claimed the panel went through the hooked one. | shell/messaging | FIXED | uncommitted |
**B-024 and B-028, 2026-12-30 — what each is `FIXED` on.** Both were fixed by the architect and
both false comments corrected rather than dropped.

- **B-028 has a negative control that bites.** A new test in `tests/unit/overlay/answered.test.ts`
  sends the panel's own message through `createRouter`, not through `createResponder`. Removing
  the one-line thread-through fails it: *"and the overlay must not be left asking a question
  already answered: expected +0 to be 1"* — the browser's finding, reproduced in 5 ms. The whole
  reason the original tests missed this is that every one of them called the implementation
  directly and none went through the instance the side panel uses.
**B-024, 2027-01-01 — the test it never had, and D-084 satisfied at last.** The extraction below
is what the note further down said would be needed, and Day 17 did it: `sw.ts`'s observation facts
now live in `src/shell/adapters/channelFacts.ts`, which loads under vitest with **no `chrome`
global at all** (two tests assert that absence directly). A service-worker lifetime is one
`createChannelFacts` instance, so "same worker, second session" is that instance used twice, and
**both halves of the bug are now pinned separately**: the stale YES (session 1 on a granted page,
then `sessionEnded()`, and session 2 must neither inherit the overlay nor record a gap it has not
asked about) and the stale NO (session 1's refusal must not carry forward as recorded evidence).
Reverting the reset to its pre-D-110 no-op **fails four tests**, with the failure text recorded in
the Day 17 session log — and the "a pause keeps the page" test correctly does *not* fail, which is
what proves the control tests the reset rather than the module. **D-084's bar is met for B-024**,
115 days after the row was opened and 16 days after it was marked FIXED on the architect's reading
of the code alone. The note below is kept as written, because it was true when written and is the
reason this extraction was scheduled.

- **B-024 has no unit test, and cannot have one today.** The reset is in `sw.ts`, which registers
  `chrome.*` listeners on import and therefore cannot be loaded under vitest — the same wall that
  keeps B-019 undemonstrable. The fix is verified by reading, and the behaviour is reachable by an
  e2e that starts a second session in one worker lifetime. **Settling it properly needs the
  observation facts extracted from `sw.ts` the way `overlayLifecycle` was**, which would also
  settle B-019; that is a Day 17 task, not an end-of-day change.


Severity: `S1` release blocker · `S2` major · `S3` minor · `S4` cosmetic.

**Day 15 verification note.** B-007 to B-013 are marked FIXED on the strength of my own checks, not
the implementers' reports: `npm run typecheck` exit 0, `npx vitest run` 77 files / 2,282 tests, and
for the S1 a probe I wrote myself that asserts the *user-facing* guarantee rather than the counter —
drift to DRIFTED through real observations, let the real policy decide a check-in, stamp it as the
shell does, restart, and then ask `decideAlert` what happens next. With the fix it answers
`cooldown`; with the fix reverted it answers `deliver`, which is the second interruption. That
control is the reason the row reads FIXED. The end-to-end confirmation in `tests/e2e/alerts.mjs` was
still being rewritten when these were flipped, because the suite asserted the old contract.

**And a correction to that note, which is the point of keeping one.** I flipped B-012 and B-013 to
FIXED on the strength of having *ruled* on them (D-078, D-079), not of anyone having implemented
them — neither ruling was in any implementer's brief, because I wrote the rulings into the spec and
then never assigned them. The e2e's author caught it: told to narrow its two-button assertion, it
checked `src/`, found `ALERT_BUTTON_KEYS` still carrying `"action.relevant"` and `"This is
relevant"` still in a freshly built `dist/sw.js`, and **refused** — narrowing it would have turned
the suite red against a contract the product does not hold, which is the one thing that file must
never do. B-012 is now genuinely fixed and controlled; **B-013 is reopened**, because it never was.
This is the same fault the whole day has been about, committed by me in the ledger that exists to
catch it: a true-looking record standing over work that did not happen.

## Note on B-015 … B-018, 2026-12-30 — how far "FIXED" is earned here

D-084 says no bug row moves to `FIXED` until **the architect** has run something that fails when
the fix is reverted. That is not fully satisfied for these four, and the row should not pretend
otherwise:

- **What is established:** for each of the four, the implementer ran a negative control and
  reported the real failure output, and for B-015 and B-016 — the two S2s — the architect
  independently verified the *defect* before commissioning the fix (that `"sound"` exists nowhere
  in `src/` outside `RUNG_CHANNELS[2]`, so the old branch order was unreachable rather than merely
  wrong; and that `forget()` really did run before every validation).
- **What is not:** the architect has not re-run those controls itself. The overlay e2e was being
  written in the same tree at the time, and reverting a line in `src/` to prove a point would have
  fed a deliberately broken build to another agent — rule 4's collision by another route, which is
  exactly how D-089 happened.
- **Therefore:** these were `FIXED` on an implementer's control plus an architect-verified defect,
  and the architect's own re-run was owed once the tree was free.

**The owed re-run, done 2026-12-30, once the e2e author was out of the tree.** The architect
reverted each of the four fixes in turn, ran the tests that cover it, restored the file and
confirmed the tree identical to its backup byte for byte. All four bite:

| Bug | What was reverted | Result |
|---|---|---|
| B-015 | `ladderNotice`'s branch order back to sound-first | **4 failed / 73 passed** — including `D-098 … Day 15's set with the overlay OFF leads with the sentence the user can act on`: *expected [ 'alert_channel_unavailable' ] to include 'overlay_disabled'* |
| B-016 | `forget()` back ahead of validation in `takeResponse` | **4 failed / 45 passed** — including *the record the TTL will settle* |
| B-017 | the H2 `recordDismissal` write deleted | **2 failed / 23 passed** — the navigation race records nothing again |
| B-018 | the diag on a refused TTL alarm deleted | **2 failed / 22 passed** — `expect(f.diag).toEqual([OVERLAY_TTL_ALARM_DIAG])` |

With all four restored: `npx vitest run tests/unit/engine tests/unit/overlay` → 21 files, 430 tests,
0 failures. The rows stay `FIXED`, and now on the architect's own evidence rather than on a promise
to produce it. D-084 is satisfied for these four.

B-019 and B-020 stay open and are **not** marked fixed: both are *reasoned* rather than
demonstrated, and B-019 cannot be demonstrated at all while `src/shell/sw.ts` registers its
listeners on import and therefore cannot be loaded under vitest.
