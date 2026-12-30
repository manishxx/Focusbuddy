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
