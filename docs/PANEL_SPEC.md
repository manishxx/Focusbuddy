# Focus Buddy — side panel specification (V1)

| Field | Value |
|---|---|
| Status | **v1.1** — v1.0 Day 13 Session A; corrected in Session C where the implementer and the reviewer found it wrong (every correction is marked inline, with what v1.0 said) |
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

   **The one exception, amended in Session C (D-056).** "End it and start this one" on the conflict
   card sends `session.stop` and then `session.start`, because the contract has no `replace` option
   on `session.start` and inventing one is an engine change. The exception is only granted with its
   failure handling written out: the second command's refusal must return the user to the confirm
   form with the draft intact and say that the previous session ended and this one did not start.
   The review found this path shipped with no failure handling at all and the conflict view never
   cleared — a session ended, nothing new started, and nothing on screen changed. A later day should
   give the refusal a `replace` option and retire the exception.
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

The panel never calls `chrome.runtime.onMessage`, so the snapshot key is the only push channel.
**Correction (Session C):** this rule is enforced by the `UI_SYNTAX` entry of `no-restricted-syntax`,
scoped to `src/ui/**` in `eslint.config.js`. There is no `fb/no-ui-onmessage` rule; the `fb` plugin
defines only `chrome-access`, `chrome-call-args` and `core-imports`. v1.0 named a rule that does not
exist, which would have sent a later day looking for it.

### 2.2 Writing
`src/ui/shared/client.ts` exposes `send(type, payload)`:

- Builds exactly `{ v: 1, id, type, payload }` with a fresh `id` per call (`crypto.randomUUID()`).
- Resolves with the reply's `data` when `ok`, rejects with the `ErrorCode` when not.
- `type` is typed so that the panel cannot name a type the router does not dispatch today.
  *(v1.0 listed `break.start`/`break.end`/`break.extend` as additions to `SessionCommandType`; they
  are already members of it.)* A type the router answers `not_implemented` may be in the union, but
  the control that would send it renders disabled with its reason instead (§6).
- Every caller handles rejection; a failed command shows §4.7 and leaves the view as the snapshot
  describes it. A command is never retried automatically.

### 2.3 The clock
`src/ui/shared/minutes.ts`:

- `minutesLeft(endsAt, now)` → whole minutes, **rounded up**, never negative. *(v1.0 said floor.
  The shell's `formatDuration` rounds up "so '1 min' is shown until time is really up", and the same
  `{timeLeft}` value goes into the toolbar tooltip and the extend and continue notifications, so a
  flooring panel would disagree with the tooltip by a minute and show "0 min left" for the last 59
  seconds of a live session. D-054 moves the one rule into `src/core/session/time.ts`; the shell and
  the panel both call it, and a test pins their outputs equal across the boundaries.)*
- `useMinuteTick()` re-renders at the next minute boundary of the *displayed* value, by scheduling
  a single `setTimeout` for `(endsAt - now) % 60_000 || 60_000`, with the modulo taken positively so
  a passed `endsAt` cannot schedule a negative delay. Rescheduled after each fire. No `setInterval`,
  no per-second render. *(The implementer first reported this formula as off by one, which is true
  for a flooring display and false for a rounding-up one: `ceil(r / 60_000)` changes **at** the
  boundary. With the rounding settled, the formula stands as written.)*
- **PAUSED (corrected in Session C; this was wrong and the implementer caught it by rendering it).**
  v1.0 said `endsAt` moves with `at` while paused, so the remaining minutes are constant. That holds
  only at the moment of a *publish*. `endsAt` is an absolute instant, a pause republishes nothing
  (the snapshot goes out only when its content changes), so `endsAt - now` keeps shrinking while the
  session is frozen: a panel left open across a ten-minute pause showed "15 min left" on a session
  frozen at 25.

  The panel uses `endsAt - pausedAt` for PAUSED — two fields of the same snapshot, no clock, no
  derived fact, no second freeze — and passes `undefined` to `useMinuteTick`, so no timer is
  scheduled for a value that cannot change. **ON_BREAK had the identical defect and no `pausedAt` to
  repair it with, and was fixed on Day 14 (D-055):** `endsAt()` now freezes on the open pause
  whatever the state, and `pausedAt` is published for ON_BREAK too, so the panel reads the frozen
  remainder by one rule in both states. It had not surfaced because §4.5 renders the break's
  end time and no time left. Recorded as a known defect (D-055) for whichever day first shows
  remaining time during a break; the panel cannot repair that one from the snapshot alone.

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

**Session C:** this table was short by thirteen keys that the views actually need — a loading
heading, a session heading (§3 forbids the product name there), the not-yet reason, the confirm
form's own field labels and the three mode names, a Dismiss label, and the next-step hint. They
shipped and are upheld (D-054). A spec that lists the strings must list all of them, or the
implementer writes the rest and nobody reviews the copy.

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
- Time left: `label.timeLeft` with whole minutes. **No progress bar (amended in Session C, D-056).**
  v1.0 mandated one; `UiSnapshot` carries `plannedMin` but nothing that expresses an extended
  session, so after "Add 15 minutes" the bar runs backwards — 83 % full to empty on a session with
  more time than before. It is `aria-hidden`, so it was a visual-only lie, which is still a lie. The
  bar returns on the day the snapshot carries a total.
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

**The announcement rule.** The visible status line is never a live region. A separate visually
hidden `role="status"` region carries the words **only for the rows UX_GUIDELINES §4 marks
"Announced? yes"** — `drifted`, `recovering`, `paused`, `break` — and is empty for every other
status while the identical words are on screen.

**Correction (Session C).** v1.0 of this section said the region carries the text "for every status
except `unsure`". That was wrong, and the implementer was right to refuse it: it would announce "On
task" on every tab change, which is the precise opposite of what §4 asks for ("This keeps tab
switching silent for screen-reader users"). The mechanism in v1.0 — two nodes, one populated — was
right; the set was not. §4's table is the authority.

## 5. Tests (per-file 80 % lines, as everywhere)

New: `tests/unit/ui/*.test.tsx`, jsdom, Testing Library, `axe-core`. The vitest include gains
`tests/unit/ui/**/*.test.tsx`; the UI files join the coverage include list.

1. **Rendering**: each snapshot in §4 renders its own view and no other; `ENDING` cannot be
   constructed to reach a page.
2. **Clock**: minutes floor correctly at boundaries; a paused snapshot re-read 10 minutes later
   shows the same minutes; no timer fires more often than once a minute (fake timers).
3. **Announcements**: every status that §4 does not mark announced leaves `role="status"` empty
   while its words are on screen; the four announced rows fill it. A property over all eleven
   renderings (the six `SnapshotStatus` values, the three attention overrides, paused and break).
   *(v1.0 said "all seven statuses"; `SnapshotStatus` has six values.)*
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
- **"View what's recorded"** and **Mute/Unmute**: their commands are `not_implemented`, so the menu
  items render with `aria-disabled="true"` and their reason, **staying in the tab order**. v1.0 said
  "disabled"; the review found that `disabled` takes the control out of the tab order and takes the
  reason with it, so the explanation reached sighted mouse users only — and `pages.css` already
  styled the `aria-disabled` pattern that nothing emitted.

## 7. Acceptance

- AC-16: a monitoring indicator is on screen whenever `session !== null`, in words, not colour.
- AC-13: test 4 passes.
- AC-30: test 5 passes (the automated half; the VoiceOver half stays an owner check).
- FR-P2: the panel holds no per-tab state and no tab id; nothing in it reads `chrome.tabs`.
- FR-P4: contrast and target sizes come from the shared stylesheet. **They are not checked by axe**
  (corrected in Session C): under jsdom `color-contrast` can only ever return *incomplete*, because
  there is no layout and no rendered pixel, and `target-size` passes vacuously — the reviewer
  demonstrated both by running axe-core 4.14.1 against a deliberate 1.07:1 pair and a 4 × 4 px
  button. v1.0 asserted a check that does not exist. Contrast is now asserted by a deterministic
  test over the colour tokens in `pages.css`, the axe pass no longer discards `incomplete`, and
  target size in a real browser stays an owner check (M26 §5).
- `npm run ci` exit 0 with per-file coverage held.
