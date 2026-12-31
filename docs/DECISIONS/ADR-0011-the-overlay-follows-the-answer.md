# ADR-0011 — The overlay's life follows the answer, not the delivery

- **Status:** Accepted (Day 16, architect)
- **Closes:** B-021 / D-104
- **Amends:** ADR-0009 (deliverable channels), D-093 (the overlay is driven by the effect runner)
- **Relates to:** OVERLAY_SPEC §2, §4, ALERT_SPEC §4.3, AC-05

## The problem

Day 16 shipped a Strict overlay that a real browser proved nobody can answer.

An end-to-end run measured the overlay's whole life on the page at **6 ms, 8 ms and 21 ms**
across three runs. It mounts on the drifted page and is gone again before a human could
see it, let alone read it. The three interaction promises in AC-05 — a button clicked
during the countdown works, at zero the overlay stays up, Escape dismisses it — are all
true of the content script in isolation and all **unreachable through the product**.

The mechanism is four lines in four files, and every one of them is doing what it was asked:

1. `engine.ts`, the `ShowOverlay` effect case, queues one `confirm` carrying the delivery's
   outcome. That is D-093, and it is why `deliveredVia` can honestly name `"overlay"`.
2. `reducer.ts:386` — `confirm` does `delete settled.pending`.
3. `sw.ts:155` — every state notification calls `overlayLife.removeStale(state)`.
4. `overlayLifecycle.ts`, `removeStale`, keeps an overlay only while a level-3 `pending`
   stands.

So the `confirm` that the overlay's own delivery queues clears `pending`, and the next
state notification removes the overlay that delivery just put up. Each step is correct in
isolation; the composition destroys the feature.

Worse, `tests/unit/overlay/lifecycle.test.ts:246` **asserts this behaviour** — "the
intervention settled" → `removals === 1`. The unit suite ratified the bug, which is why
2,494 passing tests said nothing about it. The e2e author read the mechanism out of the
source before its run, then measured it; the architect verified all four lines before
commissioning any fix.

## The root cause, stated so it is not fixed again by accident

**`pending` means "a delivery has been attempted". It does not mean "the user has not yet
answered".** Reconciling the overlay's presence on a page against `pending` conflates the
two, and the conflation was invisible until Day 16 because no earlier channel had a
presence to reconcile.

Levels 0 and 1 are fire-and-forget. A badge, a panel line and an OS notification all
outlive `pending` naturally, because nothing in the product reconciles them against it: an
OS notification sits in the tray on Chrome's terms, not ours. The overlay is the **first
channel whose on-screen presence is reconciled against session state at all**, and it was
wired to the only state field that looked like it meant "an intervention is outstanding".

That field never meant that. ALERT_SPEC §4.3 is explicit that the outcome comes back as its
own input and the counters move only after a delivery that really happened — `pending` is
the record of an *attempt in flight*, and `confirm` is what closes the attempt, not what
closes the conversation with the user.

## The decision

**An overlay stays up until the person answers it, the clock answers for them, or the
session stops.** Nothing else takes it down.

It stays up while **both** hold:

- a session is ACTIVE — `state !== null && state.session.state === "ACTIVE"`; and
- the adapter still holds the pending nonce record for the intervention the lifecycle is
  showing.

It comes down on exactly three events:

| Event | Who takes it down | What is recorded |
|---|---|---|
| The user answers it | `takeResponse` consumes the nonce; the response path calls `forget()` | the real answer, by `respond.ts` |
| The TTL elapses | `ttlElapsed` → `settleStale` | `dismissed` — they walked away (D-092) |
| The session stops being ACTIVE | `removeStale` | nothing |

`pending`, and `pending.level === 3`, leave `removeStale`'s guard entirely. What remains
there is the session-level question only, which is the one a state observer can actually
answer.

> **Correction, made after the independent review (D-111).** This section first said the
> overlay comes down on those three events "and no others". That is false, and the reviewer
> found it by checking the sentence against the code rather than against this document.
> **Two further paths remove an overlay, and both are correct:** `overlayTabGone`, when the
> document itself has gone (navigation or tab close — recorded `dismissed`, API_CONTRACTS
> §4.8), and `deleteAll` step 3, when the user is erasing everything. The three events above
> are the three ways an overlay's **question** ends; these two are the page or the data
> ceasing to exist underneath it. The absolute is removed deliberately: a reader checking
> the code against it would find two counterexamples, and the likeliest result of that is
> someone deleting a correct path to match a document.

### The hole this opens, and the hook that closes it

With `pending` out of the guard, an intervention answered from **another surface** — the
side panel, the intervention page, a notification button — would leave the overlay standing
on the page until its TTL. The answer was given; the overlay would not know.

There is exactly one place to close that, and it already exists: `createResponder` in
`src/shell/messaging/respond.ts` is the single implementation every surface funnels
through, which that module's own header states as its reason for existing — "one
implementation, so a response means the same thing wherever it was given". The lifecycle
gains one narrow method, `answered(interventionId)`, which removes and forgets **only** when
it is showing that same intervention, records nothing, and is a no-op otherwise.

A reconciliation loop that re-reads `InterventionRecord`s on every state notification was
considered and rejected: it would put an asynchronous storage read on the hot path to
re-derive a fact the shell already holds at the moment it changes.

## What this costs

**`deliveredVia` keeps its meaning and loses an implication.** It still names `"overlay"`
when the overlay really ran, which is D-088 and stays true. It never meant "and the user
could use it" — Day 16 simply had nothing that could tell those apart. The record's
`response` field is where "did they answer" lives, and after this change an unanswered
overlay reaches `dismissed` through the TTL rather than through a silent teardown.

**One test changes its subject rather than being deleted.** `lifecycle.test.ts:246` asserted
the old behaviour honestly and in good faith; it is now the test that proves the overlay
survives its own `confirm`.

## What is still not proven, and will not be claimed

This ADR is accepted on a verified mechanism and a unit-level fix. **AC-05's interaction
bullets are not claimed as met on the product path until the overlay e2e has been re-run
against the fix in a real browser.** The suite that measured the defect exists now
(`tests/e2e/overlay.mjs`), so the re-run is the evidence, not an argument.

## The lesson, since it is the fourth of its shape this day

Three times on Day 16 a control failed to bite on its first run, and each time the cause was
a weak test rather than weak code. This is the same fault at the next level up: every one of
the four lines above had a test, each test passed, and the composition had none. A feature
assembled from separately-tested correct parts is not tested. The thing AC-05 promises is a
thing a person does, and only something that drives the product end to end could have
noticed that the person never gets the chance.
