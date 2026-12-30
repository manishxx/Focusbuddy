# API contracts (internal messaging)

| Field | Value |
|---|---|
| Status | **v1.2 (Day 07, D-022): adds two error codes, the `SessionDraft` definition and the `cappedAt` reply.** Earlier: v1.1 (Day 04, D-018). v1.0 approved Day 03; v1.1 adds the commands and snapshot fields the Day 04 UX review found missing |
| Scope | Messages between extension contexts. There's no external API: no `externally_connectable`, and no `onMessageExternal` listener |

## 1. Envelope

```ts
type Request = {
  v: 1;                       // contract version
  id: string;                 // random UUID, used to match the reply and for logs
  type: CommandType;          // see §3
  payload: unknown;           // validated per type
  nonce?: string;             // required only for overlay.response (§4)
};

type Reply =
  | { id: string; ok: true; data?: unknown }
  | { id: string; ok: false; error: ErrorCode };   // codes only, never free text that could carry a URL

type ErrorCode =
  | "invalid_message" | "unknown_type" | "forbidden_sender" | "invalid_state"
  | "not_found" | "permission_missing" | "storage_error" | "internal"
  | "invalid_argument"    // v1.2 (D-022): a payload value is out of range
  | "not_implemented";    // v1.2 (D-022): a known command whose handler isn't built yet (removed before release)
```

Rules:
- Validation uses a schema per `type`. Unknown fields are rejected, strings have length caps (task label ≤ 120, objective ≤ 300, notes ≤ 500, keywords ≤ 40 × 60 chars, title substring ≤ 60), and numbers have range checks.
- A message that fails validation gets `invalid_message` and changes nothing.
- Commands are **idempotent where possible** (`session.pause` when already paused → `ok: true` with no change).
- **`runtime.sendMessage` broadcasts to every extension context**, so "only the SW receives" must be *enforced*. UI pages register **no** `runtime.onMessage` listener (lint rule). The offscreen document ignores everything except `audio.play` from the SW and returns `false` for all other messages.

## 2. Sender validation

The router classifies `chrome.runtime.MessageSender` using **exact** comparisons:

| Sender class | Recognised when | Allowed types |
|---|---|---|
| `extension_page` | `sender.id === chrome.runtime.id` **and** `sender.url` (without query or hash) is exactly `chrome.runtime.getURL(p)` for `p` ∈ {`sidepanel.html`, `options.html`, `intervention.html`} | Everything in §3 except `overlay.response` |
| `overlay` | `sender.id === chrome.runtime.id`, `sender.tab` present, `sender.frameId === 0`, `sender.documentId` equals the stored `overlay.pending.documentId` | `overlay.response` only, with a valid nonce |
| anything else, including any sender whose URL merely *ends with* an extension file name | — | none → `forbidden_sender` |

Content scripts can't forge `sender.url`: the browser sets it from the frame's committed URL. The v0.1 rule ("URL ends with `/offscreen.html`") could be matched by `https://evil.example/offscreen.html` and has been removed.

## 3. Commands (UI → SW)

| Type | Payload | Effect / reply data | PRD |
|---|---|---|---|
| `parse.intent` | `{ text: string ≤ 1000 }` | `{ draft: SessionDraft, warnings[] }`; nothing is stored. A wrong shape or type → `invalid_message`; text over 1,000 characters → `invalid_argument` (a value out of range, D-026). Works in safe mode and when storage can't open: the default mode is then used | FR-T1, T2 |
| `session.start` | `{ draft: SessionDraft }` where `SessionDraft = SessionConfig & { plannedMin: 5–480 }` with `mode` optional (defaults to prefs) (D-022) | Starts and shows a start notification + badge; replies `{ sessionId }`. If one is active → `invalid_state` with `{ activeSessionId }` (AC-29) | FR-S1, S4 |
| `session.pause` / `session.resume` | `{}` | State change | FR-S6 |
| `session.continue` | `{}` | Confirms "Continue your session?" after an absence auto-pause | BR-1 (amended) |
| `session.extend` | `{ minutes: 5–120 }` | Re-schedules the end alarm; total ≤ 480. Over the cap → clamped, reply `{ cappedAt }` (D-022) | FR-S6 |
| `session.stop` | `{}` | ENDING → summary → ENDED | FR-S6, H3 |
| `session.updateNote` | `{ objective?: string, nextStep?: string }` | Updates the session | FR-S7 |
| `relevant.preview` | `{ interventionId }` | **v1.1.** Reply `{ host, mixedUse: boolean, suggestedWords?: string ≤ 60 }`. The SW reads the live title of the intervention's tab (`tabs.get`) and proposes words for mixed-use hosts. Nothing is stored; the reply is shown once and discarded. Excluded or private-window context → `invalid_state` | J8, D-018 |
| `session.addRelevant` | `{ interventionId, words?: string ≤ 60, remember: boolean }` | **v1.1 (was `{host, titleSubstring}`).** The SW derives the host from the intervention, never from the page. `words` (user-edited, mixed-use hosts only) becomes `titleSubstring`. Also records the `relevant` response for that intervention, so the UI sends **one** command. `remember: false` = session-only override (`ActiveState.sessionOverrides`, deleted at session end); `true` = `overrides.global`. Refused with `invalid_state` for an excluded host | FR-T4, J8 |
| `overrides.list` / `overrides.remove` | `{}` / `{ host, titleSubstring? }` | Manage remembered overrides | FR-H6 |
| `break.start` | `{ minutes: 1–60 }` | ON_BREAK (BR-2) | FR-I5 |
| `break.end` | `{}` | ACTIVE | J6 |
| `break.extend` | `{ minutes: 1–15 }` | **v1.1.** ON_BREAK stays ON_BREAK with a later `breakEndsAt` (capped at session end, BR-2). Re-arms `fb.breakEnd`; resets the BR-3 single repeat | J6, D-018 |
| `recovery.focusLastTab` | `{}` | **v1.1. Implemented Day 15.** Focuses the last relevant tab if it still exists (FR-R2), else `not_found` — which also covers no session, no `lastRelevant` and **safe mode** (no focus port). It names no intervention on purpose: going back to your tab is navigation, not an answer to a check-in, so the panel falls back to it whenever it has no check-in id (D-074) | FR-R2 |
| `notify.test` | `{}` | **v1.1. Still `not_implemented` after Day 15** — the `notifications_unavailable` notice it feeds is raised instead by a delivery Chrome refuses (ALERT_SPEC §4.3). Shows one test notification (onboarding/settings). Reply `{ level }` from `getPermissionLevel`; the user's "Did you see it?" answer goes to `prefs.update { notificationsSeen: boolean }`. `false` raises the `notifications_unavailable` notice (FR-I10, SD-9) | FR-I10 |
| `audio.sample` | `{ tone, volume }` | **v1.1.** SW forwards one `audio.play` to the offscreen document (pages never message it directly) | FR-I9 |
| `intervention.respond` | `{ interventionId, response: "back" \| "break" \| "mute" \| "stop" \| "continue", muteMinutes?: 15\|60\|-1, breakMinutes?: 1–60 }` | **Implemented Day 15.** Records the response (`relevant` goes through `session.addRelevant`, v1.1). `stop` is only sent after the UI's inline confirm. `back` focuses the last relevant tab if it still exists (FR-R2). Unknown or stale id → `not_found`; `relevant` is still `not_implemented` until `session.addRelevant` exists, and an out-of-range `response` is `invalid_argument` rather than `invalid_message` — the field is there, the value is not one of ours. **Day 15 Session C:** the first answer is the answer — a record already carrying a `response` is not overwritten, on either route, so a notification button pressed twice, or pressed after the panel, cannot destroy the answer the user actually gave; the action still runs, because someone who presses "Back to task" twice means it twice, and nothing is reported as an error because nothing they asked for failed. A click arriving after the worker that created the notification has died now resolves through the **stored** record rather than memory (D-079), and one that cannot be resolved clears the notification instead of navigating, since a dead notification may belong to a previous session whose last relevant tab is a different task's | FR-I5 |
| `mute.set` | `{ minutes: 15 \| 60 \| -1 (rest of session) \| 0 (unmute), alsoPause?: boolean }` | **Implemented Day 15**, as a session command rather than a bare write: it sets `policy.mutedUntil`, and `alsoPause` is one reducer pass so "muted and paused" cannot half-apply. Mute (BR-7). `alsoPause` = the "Mute and pause" composite | FR-I11 |
| `prefs.get` | `{}` | `{ prefs }` | FR-H1 |
| `prefs.update` | `{ patch: Partial<Preferences> }` | Validated merge; replies with the effective prefs | FR-H1 |
| `permissions.changed` | `{}` | SW re-reads `permissions.contains`; sent by a page after a gesture-based `permissions.request` / `remove` | SD-2 |
| `history.list` | `{ limit ≤ 50, before?: number }` | Session summaries (aggregate tier only) | FR-H2 |
| `summary.get` | `{ sessionId }` | `{ summary }` | FR-H3 |
| `summary.setObjectiveDone` | `{ sessionId, done: boolean }` | Sets `objectiveDone` | FR-H3 |
| `recorded.view` | `{}` | Everything stored right now: active-session segments (hosts/classes/times), overrides, history summaries | FR-H6 |
| `data.deleteSession` | `{ sessionId }` | Deletes that session's records | FR-H4 |
| `data.deleteAll` | `{ resetPreferences: boolean }` | DATA_MODEL §6 (AC-12) | FR-H4 |
| `diag.get` | `{}` | Local diagnostic log (error codes only) | ARCH §10 |

## 4. Overlay protocol

1. When the SW decides on L3, it creates `nonce = crypto.randomUUID()`.
2. **Injection call 1:** `executeScript({ target: { tabId, frameIds: [0] }, files: ["overlay.js"] })`. Record `documentId` from the returned `InjectionResult`.
3. Store `{interventionId, nonce, tabId, documentId, expiresAt = now + 2 min}` in **`storage.session`** (`overlay.pending`; trusted contexts only), not in storage.local.
4. **Injection call 2:** `executeScript({ target: { tabId, documentIds: [documentId] }, func, args: [{ nonce, interventionId, text, countdownSec }] })`. Targeting the same `documentId` means a navigation between the two calls makes call 2 fail instead of landing in a different document. Both run in the **isolated world** (never `world: "MAIN"`), so the nonce isn't visible to page scripts.
5. `text` is a generic message-bank phrase (`overlay.title.generic`, "Back to your session?"). The task label is included only if `prefs.overlay.showTaskLabel` is on (default off), because anything rendered into the page's DOM is visible to the site, even inside a closed shadow root.
6. The overlay renders in a closed shadow root. It uses a top-layer `<dialog>`/popover where available (ARCH §13 V8), so page CSS can't easily cover or hide it. It reacts to keys **and clicks** only when `event.isTrusted`. Buttons work immediately, during the countdown.
7. A response sends `{ type: "overlay.response", nonce, payload: { interventionId, response: "back" | "continue" | "relevant" | "break" | "mute" | "stop" | "dismissed", breakMinutes?: 5 | 10 | 15, muteMinutes?: 15 | 60 | -1 } }` (v1.1 adds `break` and the duration fields; the overlay shows its own chip choosers because a content-script click can't open the side panel). `relevant` here: on a non-mixed host it adds a **host-only, session-only** override. On a mixed-use host the SW adds nothing; it opens `intervention.html#relevant` so the user picks the words there, which completes via `session.addRelevant`. `stop` is sent only after the overlay's own inline confirm. The SW accepts it only if the nonce matches, hasn't expired, and `sender.tab.id` and `sender.documentId` match. The nonce is single-use.
8. If the page navigates or the tab closes, the intervention counts as `dismissed`. A session ending removes the overlay (`RemoveOverlay`).

**What the nonce does and doesn't protect.** It stops stale or duplicated overlays, and stops responses from the wrong document. It does **not** protect against a fully compromised page renderer, which could also read whatever the overlay renders. That's why the overlay shows generic text by default, and why every response is benign: back, continue, mute, stop and relevant only affect the user's own session. Residual risks: the site can detect that an overlay appeared (fingerprinting a drift moment), and can try to visually obstruct it (SECURITY T17, T18).

## 5. SW → offscreen

| Type | Payload | Notes |
|---|---|---|
| `audio.play` | `{ tone: "chime" \| "soft" \| "bell", volume: 0–1 }` | Tones are generated with an oscillator. No file fetch is needed (works under the strict CSP). One shared AudioContext (SD-11) |

The offscreen document accepts `audio.play` only when `sender.id === chrome.runtime.id` and `sender.tab` is absent, plus an exact SW sender check once its `sender.url` is confirmed (ARCH §13 V2; fallback: a port opened by the offscreen doc). The SW creates the document on demand behind an in-flight promise guard and treats "already exists" as success.

## 6. UiSnapshot (SW → pages via `chrome.storage.session` key `ui.snapshot`)

Published **only when its content changes**.

```ts
type UiSnapshot = {
  v: 1;
  at: number;                              // epoch ms
  session: null | {
    id: string;
    state: "ACTIVE" | "PAUSED" | "ON_BREAK" | "ENDING";
    awaitingContinue: boolean;
    awaySince?: number;                    // v1.1: start of the absence that caused an auto-pause (for "away for about N min")
    taskLabel: string; objective: string; nextStep?: string;
    plannedMin: number;
    endsAt: number;                        // an absolute instant, meaningful only at `at` (see below)
    pausedAt?: number;                     // the moment the session clock stopped — a pause or a break (v1.x: ON_BREAK too, D-055)
    breakEndsAt?: number;                  // when the break itself is over (ON_BREAK only); a different fact from pausedAt
    mode: "gentle" | "adaptive" | "strict";
    attention: "ACTIVE_INPUT" | "IDLE" | "LOCKED" | "BROWSER_UNFOCUSED";
    status: "on_task" | "unsure" | "drift_pending" | "drifted" | "recovering" | "excluded";
    currentContextLabel?: string;          // a host, "Private site", "Private window" or "Browser page"; never a title or URL (v1.1: "Excluded site" renamed)
    mutedUntil?: number;
    pendingIntervention?: { id: string; level: 1 | 2 | 3; message: string; createdAt: number };
    recovery?: { message: string; lastRelevantTabAvailable: boolean };   // message may contain the live title
  };
  notices: Array<{ code: "notifications_unavailable" | "overlay_permission_missing" | "overlay_unavailable_page" | "storage_error" | "prefs_reset" | "safe_mode"; at: number }>;
  lastSummaryId?: string;
};
```

**`endsAt` while the session clock is stopped (fault found Day 13, fixed Day 14, D-055).**

*The fault, kept here because it is the reason the rule below exists.* This field once said "frozen
while PAUSED". It was not frozen: it is an absolute instant computed at publish time, and a pause
republishes nothing, because the snapshot goes out only when its content changes. So `endsAt - now`
kept shrinking while the session was frozen — a page left open across a ten-minute pause rendered
"15 min left" for a session stopped at 25. Day 13 repaired the `PAUSED` half inside the panel, with
`endsAt - pausedAt`. The `ON_BREAK` half could not be repaired there at all: `endsAt()` froze only on
`state === "PAUSED"`, while `ON_BREAK` carries an open pause of kind `break` and so has a frozen
remainder too, and the snapshot emitted no `pausedAt` for it — so a break's `endsAt` decayed between
publishes and no reader could tell.

*The rule, as of Day 14.* The fix is in the builder and in `endsAt()`, not in any view:

* `endsAt()` freezes on **the open pause, whatever the state** — `open.from + remaining`. A session
  cannot be ACTIVE with an open pause (reducer invariant), so ACTIVE still gets `now + remaining`.
* `buildSnapshot` emits `pausedAt: open.from` for **both** frozen states, `PAUSED` and `ON_BREAK`.

**So `endsAt - pausedAt` is the one rule for the frozen remainder, in both states**, from two fields
of the same snapshot and with no clock in it. A page needing remaining time uses that pair whenever
`pausedAt` is present and `endsAt - now` otherwise; it tests for the field, not for the state. No
surface shows remaining time during a break today (the break view shows the break's end time), but
the first one that does will now get the right number without a repair of its own.

## 7. Versioning

`v` is bumped on breaking changes. There's no compatibility window: on an extension update Chrome reloads all extension pages, so old pages don't outlive the new SW (to be confirmed on Day 05). Any message of an unknown `v` → `invalid_message`.
