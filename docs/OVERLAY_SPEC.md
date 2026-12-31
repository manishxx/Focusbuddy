# The Strict overlay — v1.2 (Day 16)

Implements FR-I6 and the overlay half of FR-I3, plus AC-05 and AC-24 as automated tests,
and finally lets F-024 claim AC-10 for the **content-script context**, which has never been
coverable because no content script existed.

Day 15 is the reason this spec is written the way it is. Every rule I wrote that day which
turned out to be false was false in the same direction: it described what the product
*should* do and was never checked against what it *could* do. So §0 says what is already
decided and not up for re-litigation, and §7 says what this day cannot prove, before §8
says what it must.

## 0. What already exists, and is not being re-decided here

The overlay's wire protocol was settled on Day 03 and has not changed:

- **API_CONTRACTS §4** — the two-call injection, the single-use nonce bound to `tabId` +
  `documentId`, the `overlay.response` message and its benign response set, and the
  `dismissed` outcome on navigation.
- **SECURITY T8–T13** — synthetic-event spoofing, the navigation race between the two
  injection calls, host-permission misuse, and the overlay-you-cannot-escape case.
- **`src/shell/adapters/inject.ts`** (Day 09) — the only caller of `executeScript`, with its
  three guards in order: hardening resolved, target class, host permission. It already
  returns `permission_missing` rather than throwing.
- **`scripts/build.mjs`** — already emits `overlay.js` as a self-contained classic IIFE and
  already fails the build if that file contains an `import` or `export`.
- **`prefs.overlay`** — `{ enabled: false, countdownSec: 5, showTaskLabel: false }`.

What Day 16 adds is the overlay itself, the permission flow, the fallback, and the tests.

## 1. Principles

1. **The overlay is the most intrusive thing this product does, so it is opt-in, and the
   opt-in is a host permission the user grants with their own gesture.** Nothing about it
   happens by default.
2. **It can always be escaped.** Escape dismisses it, its buttons work during the countdown,
   and it never covers browser chrome. T13 is the wellbeing threat and this is its answer.
3. **It renders nothing the page should not already know.** Generic text by default; the
   task label only if the user turns `showTaskLabel` on, because anything in the page's DOM
   is readable by the site even inside a closed shadow root.
4. **It reads nothing from the page. Ever.** Not the title, not the URL, not the DOM. The
   SW already knows the host it needs from `tabs` metadata.
5. **A refused overlay is a told refusal** (AC-24): a notification instead, and the panel
   says why. The product never silently does less than it said it would — Day 15's D-072,
   D-075 and B-009 are three instances of the same lesson.

## 2. When an overlay happens

Level 3 and only level 3. Per ADR-0009 the deliverable set is computed per intervention, so
`overlay` is in it when **all** of these hold at decision time:

- `prefs.overlay.enabled`;
- the host permission covers the drifted tab's origin (`permissions.contains`);
- the tab is a real web page — not `chrome://`, not the Chrome Web Store, not a view-source
  or PDF viewer, not an excluded host, not incognito (`inject.ts`'s target class);
- hardening has resolved (guard 1 — an injection racing `harden()` could expose
  `storage.session` to an untrusted context).

Any of them false and `overlay` is absent from the set, so the policy clamps level 3 to the
highest fully deliverable level — today level 1 — with `clampedFrom: 3`. **The clamp is the
fallback.** AC-24 is therefore not a special case in the shell; it is the ordinary clamp
path with a notice, which is why it can be tested without a browser.

### 2.1 When an overlay *stops* happening (ADR-0011, D-104, amended after the e2e)

This section was not here when the overlay was built, and its absence is the whole of B-021:
the spec said with care when an overlay appears and never said when it goes, so removal was
wired to the nearest state field that looked right and nobody had a sentence to check it
against. A real browser then measured the overlay's life at **6–21 ms**.

**An overlay stays up until the person answers it, the clock answers for them, or the
session stops.** It stays while **both**:

- a session is ACTIVE; and
- the adapter still holds the pending nonce record for the intervention it is showing.

It comes down on three events — the three ways its **question** can end:

| Event | What records what |
|---|---|
| The user answers it, on the overlay or any other surface | `respond.ts` records the answer; the removal records nothing |
| `expiresAt` passes | `ttlElapsed` records `dismissed` (D-092) |
| The session stops being ACTIVE — pause, break, end, or no session | nothing is recorded |

Two further paths also remove an overlay and are **not** defects (D-111): `overlayTabGone`,
when the document itself is gone, and `deleteAll`, when the user is erasing everything.
Those are the page or the data ceasing to exist under the overlay, not the question ending.

**`pending` is not one of those events, and must never be used as one.** It means "a delivery
has been attempted"; `confirm` closes the attempt, not the conversation with the user. An
intervention being settled is therefore not a reason to take an overlay off a page — it is
the single most likely wrong answer here, it was the shipped one, and a unit test asserted it.

## 3. The permission, and the gesture

`optional_host_permissions` is already declared. `permissions.request` requires a user
gesture, which a service worker does not have, so:

- The request is made **from the page the user is looking at when they turn the overlay on**
  — the options page or the side panel — inside the click handler, never from the SW.
- Turning the toggle on **without** granting leaves `prefs.overlay.enabled` false. The
  preference and the permission are two facts, and the product must not store an intention
  it cannot act on; that is the shape of D-078.
- The permission can be revoked in Chrome's own UI at any time, so `permissions.contains` is
  checked **per intervention**, never cached. A revoked permission is an absent channel, not
  an error.
- `permissions.onRemoved` flips `prefs.overlay.enabled` back to false, so the options page
  does not keep showing a toggle that no longer does anything.

## 4. What the overlay renders

A closed shadow root on a top-layer element (`<dialog>` or popover where available, per
ARCHITECTURE §13 V8), so page CSS cannot easily hide it, containing:

- **The text.** `overlay.title.generic` by default. With `showTaskLabel`, the task label.
- **A countdown**, `prefs.overlay.countdownSec`, default 5, range 5–10. It is a *display*,
  not a gate: every button is live from the first frame.

  **v1.1 correction (D-092).** v1.0 said the countdown "says when the overlay will give up
  and close itself". That was wrong and the implementer stopped on it. The bank has carried
  `overlay.countdownDone` — *"Ready when you are."* — since Day 04, and that line is shown
  **at** zero, which an overlay that closed itself at zero could never render. A five-second
  self-close also turns the most intrusive thing this product does into a flash, for people
  who need longer to read, and it would have to report an outcome: the only candidate is
  `dismissed`, so someone who looked away for six seconds would be recorded as dismissing an
  intervention they never saw resolve. At zero the line changes and **the overlay waits**.

  It does self-dismiss at `overlay.pending.expiresAt` — two minutes — sending `dismissed`,
  which at that point is true. Without it, a user who walks away returns to an overlay whose
  nonce has expired and whose buttons will be silently refused, which is T13 by another
  route. The implementer named that gap while declining to close it the wrong way.
- **The actions** — Back to task · Continue anyway · Take a break · Mute · Stop — with the
  overlay's own chip choosers for break and mute durations, because a content-script click
  cannot open the side panel.
- `prefers-reduced-motion` is respected: no transition on appearance when it is set.

It reacts to a key or a click **only** when `event.isTrusted` (T8). A page can dispatch a
synthetic click at our button; it cannot forge that flag.

## 5. What the overlay never does

No page reads. No storage writes. No network. No `world: "MAIN"`. No `eval`, no `Function`,
no remote code. It holds the nonce in a closure, not on `window`, not in a data attribute,
and not in `storage.local` — a content script can read `storage.local` by default, and the
hardening that stops that does not survive a browser restart (ARCHITECTURE §13 V1).

The existing `fb/no-network` and core-purity lint rules already fail the build on most of
these. The ones they cannot see are §8's job.

## 6. AC-10 for the content-script context

F-024 has read **"the CONTENT-SCRIPT context is NOT covered: no content script exists"**
since Day 14. After today one does, and it is the only extension context that runs inside a
page the product does not control — the one place where a network request would be easiest
to miss and most serious to make.

The e2e attaches its request observer **before** the overlay is injected, injects the real
built `overlay.js` (not a stand-in), drives a full overlay appearance and dismissal, and
asserts zero external requests from that context, with a positive control proving the
observer can see requests from inside a content script at all. Without that control the
test proves only that the observer was pointed somewhere.

## 7. What this day cannot prove

1. **That a real page cannot visually obstruct the overlay.** Top layer makes it hard, not
   impossible (SECURITY T17/T18). A hostile page is not a test fixture; this stays a
   residual risk, not a passing assertion.
2. **That the host-permission prompt behaves.** `permissions.request` needs a real gesture
   and shows Chrome's own dialog, which no test can drive. Owner check.
3. **That level 2 works**, because it does not exist until Day 17. ADR-0009 is explicit that
   a Strict user today gets notification → notification (clamped, and told) → overlay.
4. **That `prefers-reduced-motion` reads the user's real OS setting.** The media query can be
   emulated; the OS cannot. Owner check.
5. **The overlay's appearance.** Automated tests can assert the DOM, the shadow root, the
   top layer and the behaviour. Whether it *looks* like an interruption someone can forgive
   is M-class.

## 8. The acceptance bar

1. **AC-05** by a real sequence: Strict, overlay enabled, permission granted, a drift to
   level 3 — the overlay appears, its countdown shows the configured seconds, **a button
   clicked during the countdown works**, Escape dismisses it at once, and "Continue anyway"
   records `continue`.
2. **AC-24** twice over: on a `chrome://` page and with the host permission absent, the
   level-3 decision clamps, a notification is delivered instead, and the panel carries the
   notice that says why.
3. **The nonce holds.** A response with a stale nonce, a response from the wrong document,
   and a replay of a used nonce are each refused, and the refusal is `forbidden_sender` or
   an invalid nonce rather than a silent drop.
4. **A synthetic click is ignored** — a page-dispatched `click` with `isTrusted` false
   changes nothing — proved in a real browser, since `isTrusted` cannot be faked in a unit
   test and cannot be trusted from one.
5. **The navigation race** (T9): a navigation between injection call 1 and call 2 makes call
   2 fail rather than land in the new document, and the intervention becomes `dismissed`.
6. **AC-10 for the content-script context**, with its own positive control (§6).
9. **The nonce channel is really per-world** (D-095): page script cannot read
   `document.fbOverlayConfig`. The two injection calls share an isolated world but not a
   scope, and every channel that rides the shared DOM would leak the nonce to the page, so
   the overlay uses a write-only setter on `document` — on the assumption that DOM expandos
   are per-world in Chrome, which **nobody has measured**. This is a blocking assertion, not
   a note: if the assumption is false, the nonce is readable by the page and the channel has
   to change.
10. **The overlay's outcome reaches `deliveredVia`** (D-088, D-093): a level-3 record names
    `"overlay"` when the overlay really ran, and does not when it was refused.
7. **ADR-0009's non-contiguous ceiling**: a build with `{badge, panel, notification,
   overlay}` and no `sound` clamps level 2 and does not clamp level 3. This is the case the
   current integer ceiling cannot express, so it is the case most worth asserting.
8. **ADR-0010**: a timed mute survives `session.start`, a `-1` session mute does not, and
   the hourly cap counts deliveries from a session that has already ended.

### 8.11 What the runs actually settled, 2026-12-30

`tests/e2e/overlay.mjs` (~1,700 lines) exists and ran five times in Chrome 159.0.8154.113
(`npm run e2e:overlay`, kept out of `ci`). Runs 1–3 were against the overlay as first built;
runs 4–5 against ADR-0011's fix and then D-112's.

**The number this section exists for — the overlay's measured life on a real page:**

| run | build | measured life | ended by |
|---|---|---|---|
| 1 | as first built | **21 ms** | `removeStale`, against a settled `pending` |
| 2 | as first built | **6 ms** | same |
| 3 | as first built | **8 ms** | same |
| 4 | ADR-0011 | **10,026 ms** | a trusted Escape — the person |
| 5 | + D-112 | **10,013 ms** | a trusted Escape — the person |

| Bullet | Settled? |
|---|---|
| 9 — the nonce channel is per-world (**blocking**) | **Yes, measured** (D-106). Invisible by all five routes, with the page-sets-its-own-expando control that makes the negative mean something. No redesign. |
| 4 — a synthetic click is ignored (**blocking**) | **Yes.** Four kinds of page-dispatched event: nothing sent, overlay still up; then a CDP-driven *trusted* click at the same button sends exactly one response. The pairing is the control — a dead button fails it rather than passing. |
| 6 — AC-10 for the content-script context (**blocking**) | **Yes**, with its positive control: a `fetch` from inside that same isolated world *is* caught by the observer and seen by the local server. Attribution limit written into the suite. |
| 1 — **AC-05** | **Yes, through the product, from run 4.** On the overlay a real rung-3 delivery put on a real drifted page: the countdown ticks from the configured seconds, a trusted click during it opens the chooser and settles nothing, `overlay.countdownDone` renders at zero with the overlay still up, and a trusted Escape dismisses it. The Escape is also the positive control for the click check — the same reader and the same record *did* show a response once one was really given. |
| 5 — the navigation race (T9) | **Yes**, twice: as a browser fact and through the product. |
| 10 — the outcome reaches `deliveredVia` | **Yes**, both directions. |
| 2 — AC-24 | **Yes**, including D-101's one sentence per session and D-102's moved assertion. |
| §2.1 — removal follows the answer | **Yes, all three events.** A panel answer takes the overlay down 10 ms after the answer is recorded, with the session still ACTIVE so the removal cannot be `removeStale`'s doing (D-112, run 5; it was still standing with its nonce record in run 4). A pause removes it in 3,100 ms and writes **no** dismissal for a removal the user did not ask for. The TTL path is unit-tested. |

**What the e2e found that no review or unit test did.** Run 3 found B-021, the S1 — the overlay
torn off the page in 6–21 ms, which 2,494 passing tests were silent about because one of them
asserted it. Run 4 found B-028 — D-104's hook wired to only one of `createResponder`'s two
instances, so an answer in the side panel left the overlay standing — **after an independent
code review of the same change had just missed it.** Both were diagnosed from the source and
then measured, not inferred from a symptom.

**Limits, named rather than discovered later.** Six named skips: the host-permission prompt;
`prefers-reduced-motion` against the real OS setting; the `<dialog>` contention fallback
(Chrome 159 stacks modal dialogs, so `showModal()` never threw and the branch is unreachable
here); a hostile page removing the host element by **script** (T17/T18 residual, D-095, not
dressed up as covered); a level-2 delivery (Day 17); and, from D-113, the Day 17 expectation
that a Strict session with a working overlay is told nothing at session start. §8.2's
`clampedFrom` assertion was replaced by its consequence, because that field is persisted
nowhere (D-107). **B-024 is not evidenced by this suite** — its author said so before the run
rather than after: the pair of checks is consistent with the fix but cannot prove it, because
Strict + overlay ON shows the same sentence either way. The runs install a `dist/` copy whose
manifest promotes the two *already-optional* patterns to `host_permissions`, with `sw.js` and
`overlay.js` asserted byte-identical — a stated harness variance, not a silent one.

## 9. The diagnostic codes this day introduced

Three different implementers each reported a code with "no spec entry", and each was right:
the repo has **no central registry**, so every code was being named in a report and then
forgotten. This is that list. A code is written to the diag ring when something went wrong
that the user is not told about — so each line also says *why the user is not told*, because
a code with no reason to be silent should have been a notice instead.

| Code | Raised when | Why the user is not told |
|---|---|---|
| `E_OVERLAY_NO_PERMISSION` | The host permission is missing at injection time. | They **are** told: `overlay_permission_missing` (D-094). The code records the attempt. |
| `E_OVERLAY_PAGE` | The page cannot host an overlay (a restricted URL, a view with no document). | They **are** told: `overlay_unavailable_page` (D-094). |
| `E_OVERLAY_NOT_HARDENED` | The overlay was wanted before `readyHardened` resolved. | Our own start-up race, not a fact about their browser. One check-in loses its overlay and the next has it (D-094). |
| `E_OVERLAY_FAILED` | `executeScript` threw for any other reason. | Transient, with nothing actionable in it. |
| `E_OVERLAY_DISMISSED` | The document left between the two injection calls (T9). | The intervention is recorded `dismissed`, which is the user-visible outcome (D-102 / H2). |
| `E_OVERLAY_NO_DOCUMENT` | Call 2 landed in no document — the navigation race, seen from the shell. | Same event as above, one layer down. |
| `E_OVERLAY_CHANNEL_ABSENT` | The overlay is the only missing channel, the preference is **on**, and the cause is therefore a permission or a page — which cannot be named before an attempt. | Nothing true to say yet. With the preference **off** they are told `overlay_disabled` instead (D-096). |
| `E_OVERLAY_PENDING_WRITE` | The `overlay.pending` record could not be written to `storage.session`. | The overlay is not shown, so there is nothing to explain. |
| `E_OVERLAY_TTL_ALARM` | `chrome.alarms.create` refused the TTL alarm, on either the first arming or a re-arm after an early fire. | The overlay stays up and stays removable by state; only the self-dismissal is lost. Silent **because** it costs the user nothing now — but it leaves an overlay with no TTL, which is the case D-092 built the TTL to close, so it must leave a trace (B-018). |
| `E_FX_OVERLAY` | The `ShowOverlay` effect threw outside the port's own refusals. | Covered by the generic effect-failure path. |
| `E_CARRY_READ_FAILED` | The hourly cap's carried deliveries could not be read at `session.start`. | The session starts; the cap errs toward *more* interruption, which ADR-0010 accepts and names. |
| `E_QUIET_WRITE_FAILED` | The persisted mute could not be written. | The mute still holds for this session; only its survival across a restart is lost. |

**The rule this table is here to enforce:** a silent failure needs a code, and a code needs a
reason to be silent. Four of the entries above are silent because the user is told the same
thing through a notice, which is the only wholly comfortable reason on the list.
