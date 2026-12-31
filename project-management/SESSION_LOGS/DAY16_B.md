# Day 16, Session B — building the overlay

**Date:** 2026-12-30
**Orchestrator:** Claude Fable 5.2 (session model; exact version unknown)
**Implementers:** two subagents, `model: opus` requested (exact version unknown)
**Branch:** `feat/day-16-overlay`. Nothing committed during Session B.

## What was built

| Task | Who | Subject |
|---|---|---|
| D16-B1 | implementer 1 | ADR-0009's channel set in the policy; ADR-0010's carried quiet hours and surviving mute; the clamp notice |
| D16-B2 | implementer 2 | The overlay itself: content script, injection adapter, router class, options UI |
| D16-B3 | implementer 1 | `ShowOverlay` as an effect; the two overlay notices; the TTL self-dismissal |
| D16-B4 | implementer 1 | Extracting the overlay lifecycle so B3's timer could be tested at all |

Both implementers were given the files, the interfaces and the acceptance criteria, and neither
was given the other's files. The architect's own edits (specs, decisions, the message bank, the
three `NoticeCode` homes, one test fix) were made while neither was in the tree.

## Gate, run on a tree nobody else was in

`npm run ci` → **exit 0**. 87 test files, **2,478 tests, 0 failures**, per-file coverage
thresholds met; typecheck clean on all three projects; lint, format:check, message-bank lint
(229 strings), both manifest checks and both secret scans pass; `dist/` builds.

`dist/overlay.js` is 6,033 bytes and self-contained. One `import` **substring** appears in it —
`setProperty(t, n, "important")` — which is not module syntax; `scripts/build.mjs` tests with
anchored patterns rather than a substring, and the architect confirmed by inspection that no
`import`/`export` statement is present. Recorded because Day 15 spent real effort on exactly this
class of mistake: a `grep` over `dist/` is not a test (DAY15_C.md).

## What the implementers were right about, against the architect

Five rulings this session came from an implementer stopping on something the architect had
written, not from the architect's own review:

- **D-090** — seeding `lastDeliveredAt` silently changed the cooldown from per-session to
  per-hour. ADR-0010 did not say so and ALERT_SPEC §5.1 said the opposite. Found because an
  existing D-079 test broke; the implementer adapted the test, kept its own subject intact, and
  reported that a sentence in a document it was not allowed to edit had become false.
- **D-091** — three things ADR-0010 had wrong or missing, including that a delivery whose session
  record was never written cannot be seen by the `endedAt` index and so does not count toward the
  hour, which errs toward *more* interruption.
- **D-092** — OVERLAY_SPEC §4 said the countdown closes the overlay. The bank has carried
  `overlay.countdownDone` ("Ready when you are.") since **Day 04**, shown *at* zero, which such an
  overlay could never render. The spec was wrong and was amended.
- **D-093** — the overlay was wired from a state-change observer, and the implementer said so
  itself: showing is a delivery and belongs in the effect runner, and until it moved, D-088's
  `deliveredVia` could not honestly name the overlay.
- **D-094 / D-096** — two notice codes rendered since Day 13 that nothing had ever raised, plus a
  third gap with no true sentence to say. The architect closed the third from a boolean already in
  scope (`prefs.overlay.enabled`), which makes "turned off" a fact rather than a guess.

## Controls that caught the tests, not the code

Three times this session a negative control produced **no failures on its first run**, each time
because every test written for that behaviour shared an assumption that made the broken case
indistinguishable from the working one:

1. the per-record hour filter — every test filtered at the session level (B1);
2. the ladder notice's channel selection — every test was on a build with no sound, so "the sound
   is missing" and "something is missing" were the same sentence (B3);
3. the TTL dismissal's guard against overwriting a real answer — the test raced the answer
   *before* the alarm, which an earlier branch already caught, so the guard that protects the
   answer was never reached (B4).

In each case the implementer found the gap in its own tests, added the case that separates them,
and only then did the control bite. This is the discipline Day 15 found missing.

## Not verified by anything in this session

- No browser ran. Everything is proved against fakes and jsdom; no real `executeScript`,
  no real injection, no real notification button, no real alarm fired by Chrome.
- **`document` expandos being per-world** — the assumption the whole nonce channel rests on. If
  it is false the nonce is readable by the page. A blocking e2e assertion (D-095).
- `isTrusted` **acceptance**. jsdom cannot make a trusted event by any route, so the accepting
  half calls the handler directly. The **rejecting** half is real.
- The top layer, `showModal()` and a page element's inability to cover the dialog are Day 05
  measurements, not re-measured.
- The lifecycle module's **registration** inside `sw.ts`, which still cannot be imported under
  vitest. The logic is now testable; the wiring is typechecked and read, not executed.
- Page *script* removing the overlay in two lines, which no CSS armour addresses (SECURITY
  T17/T18, accepted as residual for V1).
