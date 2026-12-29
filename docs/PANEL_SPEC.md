# Focus Buddy — side panel specification (V1)

| Field | Value |
|---|---|
| Status | **v1.0, Day 13 Session A** (architect) |
| Owns | F-009 side panel assistant UI; FR-P1–P4, FR-S7 (P1), AC-13, AC-16, AC-30 |
| Inputs | PRD FR-P1–P4, UX_GUIDELINES §1–§3 (F2, F3, F6, F7, F8, F9), §4, §7, API_CONTRACTS §1–§3 and §6, ARCHITECTURE §6 |
| Depends on | F-001 lifecycle (`REVIEWED`), the `UiSnapshot` builder (Day 12), the message bank |

---

## 1. Principles for this day

1. **The panel is a reader, not a second brain.** Every value it shows comes from `ui.snapshot`
   or a command reply. It derives *nothing* about the session: no local timers counting down from
   a remembered value, no optimistic state after a command, no cached session. If the snapshot
   does not carry a fact, the panel does not show it.
2. **Writes go one way.** Every control sends exactly one command and then waits for the next
   snapshot. The panel never renders the effect of a click before the engine confirms it, because
   the engine is the single writer and a refused command must not leave a lie on screen.
3. **Quiet when unsure.** `unsure` changes the words on screen and nothing else: no announcement,
   no colour, no movement (U2). This is a rendering rule *and* an accessibility rule, and §5.3
   makes it testable.
4. **Whole minutes, no ticking.** Time left is rendered in whole minutes and re-rendered when the
   minute changes, not on a one-second interval (U6).
5. **One primary action per view** (U3), and every destructive step behind one inline confirm with
   the safe choice focused (U4).

## 2. The data path

### 2.1 Reading
`src/ui/shared/snapshot.ts` exposes `useSnapshot()`:

- On mount, read `ui.snapshot` from `chrome.storage.session` once.
- Subscribe to `chrome.storage.session.onChanged` and take `changes["ui.snapshot"].newValue`.
- Unsubscribe on unmount.
- The value is **validated before use** with the same discipline the storage validators use: wrong
  shape, wrong `v`, or unknown keys → treat as "no snapshot", never as a session. A page is a
  trusted context, but the panel still refuses to render a half-understood object, because a
  malformed snapshot is a bug, and a bug must not become a wrong claim about the user's session.
- Three distinct states, never collapsed into one: `loading` (no read has completed),
  `{snapshot}` and `unavailable` (the read threw, e.g. storage error). `unavailable` renders
  §4.6, not the empty state: "there is no session" and "I cannot tell" are different sentences.

The panel never calls `chrome.runtime.onMessage` (the `fb/no-ui-onmessage` guard), so the snapshot
key is the only push channel.

### 2.2 Writing
`src/ui/shared/client.ts` exposes `send(type, payload)`:

- Builds exactly `{ v: 1, id, type, payload }` with a fresh `id` per call (`crypto.randomUUID()`).
- Resolves with the reply's `data` when `ok`, rejects with the `ErrorCode` when not.
- `type` is typed as `SessionCommandType | "parse.intent" | "break.start" | "break.end" |
  "break.extend" | "mute.set"` — the panel cannot name a type the router does not dispatch today.
- Every caller handles rejection; a failed command shows §4.7 and leaves the view as the snapshot
  describes it. A command is never retried automatically.

### 2.3 The clock
`src/ui/shared/minutes.ts`:

- `minutesLeft(endsAt, now)` → whole minutes, floor, never negative.
- `useMinuteTick()` re-renders at the next minute boundary of the *displayed* value, by scheduling
  a single `setTimeout` for `(endsAt - now) % 60_000 || 60_000`, rescheduled after each fire. No
  `setInterval`, no per-second render.
- While PAUSED, `endsAt` already moves with `at` by the length of the open pause, so the remaining
  minutes are constant. The panel does not implement a second freeze; it asserts this with a test
  (§5.2), and if it does not hold, that is an engine bug to report, not a thing to paper over.

## 3. Strings

Every user-visible string comes from the bank through `format()`. This day moves the panel's own
hard-coded copy in and **retires the parts of the `product.ts` TODO it can honestly retire**:

- The panel's `<h1>` is the heading of the current view, from the bank — not the product name.
  `PRODUCT_NAME` stays a non-copy constant for `<title>` and the manifest only, and its TODO is
  rewritten to say so rather than deleted.
- `PLACEHOLDER_LINE` is deleted with the placeholder view.
- The manifest and `<title>` strings stay where they are: moving them needs `_locales/` and
  `__MSG_*__`, which is not this day's work. The TODO keeps those lines.

New keys (all ≤ 25 words, all four lint renderings):

| Key | Purpose |
|---|---|
| `panel.empty.title` | "What are you working on?" (F2 step 1 heading) |
| `panel.empty.label` | the field label: describe the task, how long, which sites |
| `panel.empty.example` | the visible example line under the field, not a placeholder |
| `panel.monitoring` | the monitoring indicator's words (AC-16), present whenever a session exists |
| `panel.unavailable` | §4.6: the panel cannot read the session right now |
| `panel.commandFailed` | §4.7: that did not go through, nothing changed |
| `label.goal` | the objective's field label |
| `label.task` | the task's label |
| `label.nextStep` | the next-step field label |
| `label.openSettings` | the footer link to options.html |

`label.help` already exists and is used for the footer help link (§7 consistent help).

## 4. The views

Exactly one view renders, chosen from the snapshot alone:

| Snapshot | View |
|---|---|
| `loading` | §4.0 nothing but the heading (no spinner, no flash of the empty state) |
| `unavailable` | §4.6 |
| `session === null` | §4.1 empty state |
| `state: "ACTIVE"` | §4.2 active |
| `state: "PAUSED"`, `awaitingContinue: true` | §4.4 continue card |
| `state: "PAUSED"` | §4.3 paused |
| `state: "ON_BREAK"` | §4.5 break |

`ENDING` never reaches a page: the builder publishes `session: null` for it.

### 4.1 Empty state (F2 step 1 + step 2)
Heading `panel.empty.title`. One `<textarea>` labelled `panel.empty.label`, with
`panel.empty.example` in a visible `<p>` referenced by `aria-describedby`. Primary **Set up
session** (`label.setUp`) → `parse.intent`.

The reply renders the **confirm form** (F2 step 2) in the same view, below the heading
`confirm.title` with `confirm.help`:

- Task, Goal, Length (a number input plus 30/60/90 chips with radio semantics), Sites (removable
  chips + "Add a site"), and a collapsed `label.moreDetails` holding Keywords, Check-in style and
  Next step.
- **Only parser output is pre-filled.** Next step starts empty.
- Each parser warning renders next to the field it concerns, linked by `aria-describedby`, using
  its own bank key. A warning the panel does not have a field for still renders, above the
  controls — a warning is never dropped because the layout has no slot for it.
- Primary **Start session** → `session.start {draft}`. **Back** returns to step 1 **with the typed
  text intact** (3.3.7).
- `E_SESSION_ACTIVE` from `session.start` renders `session.alreadyActive` with **Keep current
  session** (primary, focused) and **End it and start this one**.

### 4.2 Active view (F3)
In order: status line (§4.8) · monitoring indicator · Task · Goal (inline-editable, FR-S7) · time
left · progress bar · Next step (inline-editable) · muted line when `mutedUntil` is set · controls.

- Inline edit: a button-labelled field that saves with `session.updateNote` on blur or Enter and
  reverts on Escape. A save that fails reverts the field to the snapshot's value and shows §4.7.
- Time left: `label.timeLeft` with whole minutes. Progress bar `aria-hidden`, fixed colour.
- Controls: **Take a break** (primary), **Pause**, and **More options** holding Add 15 minutes,
  Mute, View what's recorded (disabled this day, with the reason in its label) and End session….
- `recovering`: the card `recovery.title` with, in order, the next-step line (`recovery.nextStep`)
  or the objective line (`recovery.objective`) — **never a page title**, see §6 — above the
  controls, kept until the status changes or the user dismisses it.

### 4.3 Paused (F9)
Status `status.paused`, frozen time left, **Resume** primary, then Add time and End session….

### 4.4 Continue card (F8)
`continue.panel` with `awaySince` from the snapshot. **Continue session** (primary),
**Change length** (the Add time chooser) and **End session…**. No other control renders: the panel
does not offer a break from a paused session it has not resumed.

### 4.5 Break (F7)
`break.started` with the end time, **End break now** and **Add 5 minutes**.

### 4.6 Unavailable
`panel.unavailable` and nothing else. No controls, because a panel that cannot read the session
cannot honestly offer to change it.

### 4.7 A command that failed
`panel.commandFailed` next to the control that sent it, cleared on the next snapshot or the next
successful command. Never a code, never a stack, never a retry.

### 4.8 Status line and announcements (§4, U2)
Icon (decorative, `aria-hidden`) plus words from `status.<status>`. Attention takes precedence in
the words only where the bank has a key for it (`status.idle`, `status.locked`,
`status.unfocused`) and the session is ACTIVE.

**The announcement rule.** A `role="status"` region holds the status text for every status
*except* `unsure`. For `unsure` the identical text renders in a sibling node outside that region.
Both nodes are never populated at once. This is how U2 is kept: a screen reader hears "drifted" and
"back on task", and never hears a guess.

## 5. Tests (per-file 80 % lines, as everywhere)

New: `tests/unit/ui/*.test.tsx`, jsdom, Testing Library, `axe-core`. The vitest include gains
`tests/unit/ui/**/*.test.tsx`; the UI files join the coverage include list.

1. **Rendering**: each snapshot in §4 renders its own view and no other; `ENDING` cannot be
   constructed to reach a page.
2. **Clock**: minutes floor correctly at boundaries; a paused snapshot re-read 10 minutes later
   shows the same minutes; no timer fires more often than once a minute (fake timers).
3. **Announcements**: `unsure` leaves `role="status"` empty while the words are on screen; every
   other status fills it. A property over all seven statuses.
4. **Keyboard (AC-13)**: with pointer events disabled, a session can be created, paused, resumed
   and stopped by keyboard alone, and Escape leaves every inline confirm without acting.
5. **Axe (AC-30)**: `axe.run` over each view reports zero violations at WCAG 2.2 AA.
6. **Commands**: each control sends exactly one command with the right type and payload; a
   rejected command leaves the rendered state equal to the snapshot's.
7. **Validation**: a malformed snapshot (wrong `v`, unknown key, missing required field) renders
   §4.6 or the empty state as §2.1 says, never a session view.

## 6. Not this day, and why

- **Intervention cards, the relevant flow, and the overlay** (F4, F5): the snapshot carries no
  intervention. Day 15 adds the policy that creates one.
- **The summary screen** (F10): F-018's computation landed on Day 12; the screen is Days 20–21,
  and `summary.get` is `not_implemented` in the router. Day 13 does not add it.
- **Settings and onboarding** (F11, F1): `options.html`, Day 20.
- **The recovery card's live-title line** (`recovery.lastTitle`) and **Return to last tab**: the
  snapshot deliberately carries no titles or URLs, and putting a live page title into
  `storage.session` would break that invariant and the privacy promise built on it. The panel
  therefore renders only the title-free recovery lines. **OQ-13**: whether a title-free channel for
  that one line is worth designing is an open question for the day that owns recovery UI; it needs
  an approval gate, not a UI day.
- **"View what's recorded"**: the command is `not_implemented`; the menu item renders disabled with
  its reason, rather than lying.

## 7. Acceptance

- AC-16: a monitoring indicator is on screen whenever `session !== null`, in words, not colour.
- AC-13: test 4 passes.
- AC-30: test 5 passes (the automated half; the VoiceOver half stays an owner check).
- FR-P2: the panel holds no per-tab state and no tab id; nothing in it reads `chrome.tabs`.
- FR-P4: contrast and target sizes come from the shared stylesheet and are checked by axe.
- `npm run ci` exit 0 with per-file coverage held.
