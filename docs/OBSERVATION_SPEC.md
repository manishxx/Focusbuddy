# Observation pipeline specification — v1.3 (Day 09)

**v1.3 (D-033)** narrows the path separators to `/` and `.` after architect probing of the v1.2 fix.

**v1.2 (D-032)** applies the independent review. Changes from v1.1: `CloseSegment` names the
`seq` it closes and the repository refuses a mismatch (a crash between persist and effects was
closing the wrong row and mis-attributing a user's time); `segSeq` stops at the cap so the
reducer and the repository agree there; a failed submit no longer marks the context as current;
sensitive path prefixes match at any segment boundary, with `.`, `-` and `_` as terminators;
`data.deleteAll` steps 2–3 really do run inside the queue, and the gate is closed in step 1;
**an observation is resolved when a session starts**; the gate retries a failed read at most
three times per wake. New codes `E_FX_SEGMENT_STALE` and `E_OBS_SUBMIT`.

**v1.1 (D-031)** resolves the 14 ambiguities the implementer raised and the four faults
architect probing found. Changes from v1.0: an explicit `CloseSegment` effect; `current`
carries `reason`; the dedup comparison is against the last *submitted* observation; the
URL **fragment** is checked for sensitive paths and terms; repeated slashes are collapsed
before path matching; one shared `www.`-stripping rule for the parser and the pipeline;
`file:`/IPv6/unparseable-host handling, step order, `since`/`lastRelevant` on the extend
path, and the `FocusChanged` dead end are all stated outright; `E_OBS_SEGMENT_WRITE` is
removed.

Scope: FR-M1, M2, M4, M5, M6, M7, M9; AC-17, AC-18, AC-20, AC-21; SECURITY T4, T11, R7.
Implements ARCHITECTURE §5.2 in detail. Classification (§5.3) and drift (§5.4) are **not**
in this day's scope; see §9.

Related: [ARCHITECTURE.md](ARCHITECTURE.md) §5.2, [DATA_MODEL.md](DATA_MODEL.md) §2/§3/§6,
[SECURITY.md](SECURITY.md), [PARSER_SPEC.md](PARSER_SPEC.md) §5.1 (the sensitive-site module).

## 1. Principles

1. **The title never leaves memory.** A tab title, URL, path or query is read, used in the
   same turn, and dropped. Nothing derived from a title is persisted either — not a hash,
   not a prefix, not a length. (Strengthens DATA_MODEL invariant 1; see D-028 in §3.4.)
2. **No work without a session.** Every listener returns before it touches any other Chrome
   API when no ACTIVE session exists (AC-20).
3. **One event per context change.** Repeats, floods and re-entrant events collapse (AC-18).
4. **Only the focused window's active tab counts** (AC-17).
5. **Private windows stay private.** Off by default; when on, host-less time accounting only
   (AC-21).
6. **Pure core, thin shell.** The pipeline is a pure function of `(RawObservation, context)`.
   The shell only reads Chrome state and hands it over.

## 2. Event sources and gating

### 2.1 Listeners (FR-M1, registered synchronously at SW top level)

| Chrome event | Why | Action |
|---|---|---|
| `tabs.onActivated` | tab switch inside a window | resolve if `windowId` is the focused window |
| `tabs.onUpdated` | URL or title change | resolve if this tab is the focused window's active tab and `changeInfo` has `url`, `title` or `status === "complete"`; ignore every other `changeInfo` key |
| `tabs.onReplaced` | prerender / back-forward swap | resolve for `addedTabId` |
| `tabs.onRemoved` | tab closed | drop the tab's dedup entry; resolve (the active tab changed) |
| `windows.onFocusChanged` | window switch, browser blur | `windowId === chrome.windows.WINDOW_ID_NONE` → `FocusChanged(false)`; else resolve |
| `windows.onRemoved` | window closed | drop dedup entries for that window; resolve |

No polling, no `setInterval`, no alarm belongs to this pipeline (FR-M1).
`tabs.onUpdated` is registered without a filter: `UpdateFilter` is not in the minimum
Chrome 120 surface we rely on, and the `changeInfo` test above is cheaper than the risk.

### 2.2 The gate (AC-20)

A module-level gate with three states: `"unknown" | "on" | "off"`.

- A fresh SW evaluation starts at `"unknown"`.
- `"off"` → every listener returns immediately. No `tabs.get`, no `windows.*`, no storage
  read, no allocation beyond the early return.
- `"unknown"` → one `session.active` existence read (the engine's repo, so it shares the
  queue and the delete epoch), then the gate becomes `"on"` or `"off"`. At most **one**
  storage read per SW wake, and concurrent events share the one in-flight promise.
- The engine sets the gate directly: `"on"` after a successful `session.start`, `"off"`
  when the state becomes `null` or ENDING or the reducer reports PAUSED/ON_BREAK. **On the
  transition to ACTIVE it also resolves once**: without that, a user who starts a session on
  the page they are already reading and never switches tab produces no segment at all, which
  is the product's central flow (review M5). The dedup and extend rules absorb a redundant run.
- A failed existence read leaves the gate `"unknown"` and the next event retries, but at most
  **three** reads per wake; after that the gate is `"off"` until the engine sets it. Retrying
  for ever would turn a persistent storage failure into a storage read per tab event (m8).
  Paused and on-break sessions are `"off"`: a paused session records no activity
  (ARCHITECTURE §5.1.1), which also keeps AC-20 true for the break case.

AC-20's test asserts the absence of Chrome calls, not merely the absence of segments:
the fake adapter counts every call and the test requires zero after the first gate read.

### 2.3 Resolution, coalescing and rate limit (FR-M7, T11)

`resolve()` is the only path from an event to an observation:

1. Coalesce: all `resolve()` calls inside a 150 ms window collapse into one run, latest
   wins. A run in flight marks itself dirty and re-runs once at the end.
2. `chrome.windows.getLastFocused({ populate: false })` → if `focused` is false, stop
   resolving and cancel any pending coalesce timer. **Nothing is sent to the engine**: there
   is no attention input for browser focus yet, so the open segment simply stays open.
   `Attention: "BROWSER_UNFOCUSED"` becomes reachable on **Day 10**, which adds the
   attention input together with the 2 s debounce ARCHITECTURE §13 V7 asks for.
3. `chrome.tabs.query({ active: true, windowId: <that window> })` → the single tab; no tab
   → stop. Window type `"normal"` and `"app"` only; `"devtools"` and `"popup"` are ignored.
4. Per-tab rate limit: if the same `tabId` produced an observation less than **1,000 ms**
   ago and the new title differs only by a title change (no URL change), the observation is
   deferred by a timer to the end of the window rather than dropped, so a flood collapses
   into one *final* observation (a dropped last event would freeze a stale title in the UI).
   A URL change is never rate-limited.
5. Build the `RawObservation` and hand it to the pure pipeline.

A context is marked current **only after the engine has accepted it** (`ok: true`). v1.1
marked it before the submit, so one transient storage failure deduped the retry away for ever
and the segment never opened (review M2).

Dedup memory: `Map<tabId, { key: string; at: number }>`, capped at **200** entries
(oldest evicted), cleared on `tabs.onRemoved`, `windows.onRemoved` and session end. It
lives in memory only and dies with the SW (§3.4).

## 3. The pure pipeline

`observe(raw, ctx) → ObservationResult` in `src/core/observation/`. No `chrome`, no DOM.

```ts
type RawObservation = {
  tabId: number; windowId: number;
  url: string;            // raw, in memory only
  title: string;          // raw, in memory only
  incognito: boolean;
  at: EpochMs;
};

type ObserveContext = {
  incognitoMonitoring: boolean;
  userExclusions: readonly string[];   // prefs
  ownExtensionOrigin: string;          // chrome-extension://<id>
};

type ObservationResult =
  | { kind: "drop"; why: DropReason }          // nothing recorded
  | { kind: "observation"; obs: Observation };

type Observation = {                 // safe to log, safe to store
  tabId: number;
  host?: string;                     // absent when excluded / internal / ephemeral
  flags: { excluded: boolean; internal: boolean; placeholder: boolean; ephemeral: boolean };
  at: EpochMs;
  /** In-memory only; stripped before the engine persists anything. */
  volatile?: { title: string; pathHint?: string };
};

type DropReason = "no_url" | "unsupported_scheme" | "incognito_off" | "malformed_url";
```

`observe` never throws. A `URL` constructor failure is `{kind:"drop", why:"malformed_url"}`.

### 3.1 Steps (ARCHITECTURE §5.2, in order)

1. **Scheme gate.** Keep `http:`, `https:`, `chrome-extension:`, `chrome:`, `about:`,
   `file:`. Everything else (`data:`, `blob:`, `view-source:`, `ftp:`, `javascript:`,
   `devtools:`, custom schemes) → `drop/unsupported_scheme`. A `file:` URL yields no host
   and is treated as `internal` (a local file is not a site, and its path is private).
2. **Incognito** (FR-M5). `raw.incognito && !ctx.incognitoMonitoring` →
   `drop/incognito_off`. `raw.incognito && ctx.incognitoMonitoring` → `ephemeral: true`
   and **no host** from here on.
3. **Normalise.** `src/core` has `types: []` and `lib: ["ES2023"]`, so the `URL`
   constructor does not exist there (ADR-0001). The pipeline uses a hand-written parser
   (scheme / optional authority / path / query / fragment) and treats anything it cannot
   parse as `malformed_url`, so a parsing gap can never become a recorded host. Adding the
   DOM lib to core to get `URL` would also admit `document` and `fetch`, so it is refused.
   `host` is the authority with userinfo and port removed, lowercased, trailing dot
   removed, and `www.` stripped **repeatedly but only while the remainder still has at
   least two labels** (`www.www.x.com` → `x.com`; `www.com` stays `www.com`). That rule
   lives in **one** module and is imported by both this pipeline and the Day 08 parser's
   site matching: two normalisers gave two answers, so an allowlisted host could never
   match the observed one. The decoded path has repeated slashes and `/./` segments
   collapsed before any matching. An http(s) host that fails the DATA_MODEL host rule
   (e.g. a Unicode host Chrome did not punycode) is `malformed_url`, not `internal`: the
   parse is not trustworthy, so nothing is recorded. IDNs stay in their `xn--` ASCII form, which is what the validator and the
   Day 08 site dictionary already use — no punycode library, no Unicode comparison
   (PARSER_SPEC §5). IPv4 literals are kept as hosts; IPv6 literals (`[...]`) yield **no**
   host (DATA_MODEL §8) and are treated as `internal`. `pathHint` = the decoded path
   truncated to 64 characters, plus `?q`-style search terms only where step 4 needs them;
   it is built in `volatile` and never escapes the engine.
4. **Exclusion on the raw data** (FR-M6, AC-09). Sensitive by host (`isSensitiveHost`,
   extended per §3.2), by path pattern, or by a sensitive search term in the query or title.
   Match → `excluded: true`, **host dropped**, `volatile` dropped immediately (so a
   sensitive title cannot reach even an in-memory classifier later).
5. **Internal.** `chrome-extension://<own id>/*`, any other `chrome-extension:` origin,
   `chrome:*`, `about:*`, `file:*`, the new-tab page, and a host-less result from step 3 →
   `internal: true`, host dropped. Opening our own intervention page never counts as drift.
6. **Placeholder** (FR-M9, SD-5). `placeholder: true` when, after trimming:
   - the title is empty, or
   - the title equals the URL, or the URL without its scheme, or the host, or the host
     without `www.`, or
   - the title is a bare site name: it equals the first label of the host
     (case-insensitive, `youtube.com` → "YouTube") with no other word, or
   - the title is one of the loading placeholders: `about:blank`, `new tab`, `untitled`,
     `loading…`, `loading...`, `…`, `...`.

   Placeholder does **not** drop the host: a placeholder on an allowed host still accounts
   time. It is re-evaluated on the next title update, which the listener set guarantees.
7. **Reduce for storage.** Build `Observation`. `volatile` is attached only when none of
   `excluded`, `internal`, `ephemeral` is set.
8. **Dedup** is in the shell (§2.3), on the key
   `` `${tabId}|${host ?? ""}|${flags}|${title}|${pathHint ?? ""}` ``, held in memory only.
   The new key is compared with the key of the **last observation actually submitted**, not
   with a per-tab entry: window A → window B → window A changes no tab and no title, so a
   per-tab comparison would drop the third event and lose a context change (AC-17). Equal
   key → the event is dropped before the engine is touched (AC-18). The per-tab map stays,
   for the rate limit and the `onRemoved` / `onWindowRemoved` bookkeeping.

### 3.2 Exclusion data (extends `src/core/exclusions/`)

- `sensitive.ts` keeps the host list (Day 08, the single source).
- Matching runs over the decoded path **and the decoded fragment**.
- **New** `paths.ts`: path prefixes that are sensitive on *any* host —
  `/login`, `/signin`, `/sign-in`, `/signup`, `/sign-up`, `/oauth`, `/auth`, `/password`,
  `/reset-password`, `/forgot-password`, `/2fa`, `/mfa`, `/verify`, `/checkout`, `/cart`,
  `/billing`, `/payment`, `/payments`, `/invoice`, `/account`, `/accounts`,
  `/settings/security`, `/settings/credentials`, `/settings/privacy`, `/settings/2fa`,
  `/settings/mfa`, `/wallet`, `/banking`,
  and the plural forms real sites actually serve, `/checkouts` above all (Shopify's checkout
  path, and the most common one on the web).
  Matching is on the decoded, lowercased path, at **any** segment boundary, not only the
  first. A token matches when it is a whole `/`-delimited segment, or when a segment begins
  with the token followed by `.`. So `/login`, `/en/login.php`, `/wp-login.php`,
  `/us/en/signin`, `/en-gb/checkout`, `/users/me/password` and `/settings/2fa` all match,
  while `/loginhelp` does not. **`-` and `_` are not terminators** (D-033): treating them as
  such excluded ordinary pages with their hosts — `/courses/accounting/cart-theory`,
  `/blog/how-to-login-safely`, `/shopping-cart`, `/payment-methods`, `/wiki/Bank_account` —
  and "a false exclusion is safe" is true for privacy but false for the product, which exists
  to tell someone where their attention went. The accepted cost is `/login-step2`. v1.1 anchored only at the start, which let `/login.php` — one of the most common login
  URLs on the web — and every locale-prefixed path through with its host recorded (review M3).
- **New** `terms.ts`: sensitive search terms, matched as whole words. **Query-string and
  fragment terms are matched on any host** — a query string is user-typed text wherever it
  appears. **Title terms are matched only on a search or results page**, defined as a host
  in `SEARCH_HOSTS` (or a subdomain of one) or a path beginning `/search`, `/results` or
  `/find`, because elsewhere the title is a page name rather than the user's words. The list
  errs wide, but a term with no sensitive meaning at all is a fault, not caution — health, money, legal, sexuality,
  immigration, addiction, self-harm and job-hunting vocabulary. The list is data, with a
  comment stating that false positives here are *safe* (they only mean "don't record"), so
  the list errs wide.
- `userExclusions` (prefs, hosts) is checked with the same subdomain rule.
- Exclusion beats everything, including an allowlist and an override (ARCHITECTURE §5.3).

### 3.3 Segments and the reducer (DATA_MODEL §2, §3)

A new reducer input:

```ts
| { kind: "observation"; obs: Observation }
```

Reducer rules (`src/core/session/reducer.ts`, new `observation()` branch):

- State `null`, ENDING, PAUSED or ON_BREAK → no state change, no effect, `error` unset
  (the gate should have stopped it; this is the second line of defence).
- Class and reason come from `ctx.classify(obs, session)` — see §9.
- **Same context** (`current` exists and `tabId`, `host`, `class` **and `reason`** all
  match) → extend. `reason` is part of the comparison because a placeholder title followed
  by the real title is the same class under Day 09's preliminary classifier but a genuine
  context change (AC-18), and because a segment must not keep `reason: "placeholder"` for
  its whole length once the real title has arrived: no new segment, no
  `AppendSegment`, `lastSeenAt` refreshed at most every 60 s (as `tick` does). This is what
  makes an SW restart cost no spurious segment (§3.4).
- **New context** → close the open segment with
  `{ type: "CloseSegment", sessionId, seq, end: obs.at }` and open the next with one
  `AppendSegment`. The repository closes the session's last row **only when its `seq` is the
  one named**; a mismatch is refused and emits `E_FX_SEGMENT_STALE`, because it means effects
  were lost between persist and run. Closing by "whatever the last row is" let a crash close
  the wrong segment and credit one host's minutes to another (review C1):
  `seq = segSeq`, `segSeq + 1`, `start = obs.at`, `attention = st.attention`,
  `host` only when the class is not `EXCLUDED`/`internal`/`ephemeral` (invariant 2).
  `CloseSegment` exists because `segments.append` deliberately never overwrites an existing
  `[sessionId, seq]` (Day 06 review F7), so re-appending the open row with an `end` is
  refused and the `end` is silently lost. Closing through the repository's close path is
  idempotent: closing an already-closed row is success, which is also what a crash
  re-append must look like (DATA_MODEL §8).
- `lastRelevant` is set only for a RELEVANT, non-ephemeral observation with a host.
- `current` is `{ segmentSeq, tabId, host?, class, reason, since }`. `since` is set **only
  when a segment opens** — applying it on an extend would drift the open segment's start
  forward. `lastRelevant` likewise moves only when a segment opens, so a stream of
  observations in one context causes no write at all, which is the point of the extend rule.
- An observation runs the "planned end has passed → end the session" check first, so it can
  never extend a session past its planned end.
- Cap: at `SEGMENT_CAP` (5,000) the repository extends the last row instead of inserting
  (invariant 6). The reducer therefore **stops incrementing `segSeq` at `SEGMENT_CAP - 1`**,
  so `current.segmentSeq` keeps naming the row the repository will touch and a seq-aware close
  still works at the cap. `SEGMENT_CAP` lives in `src/core` so both sides share one constant.
- A new segment can never start before the previous one closed: `at` is clamped to the floor.
- Drift, interventions and the policy ladder are untouched this day (§9).

### 3.4 D-028 — nothing title-derived is persisted

DATA_MODEL v1.3 defined `current.obsKey: string` as `hash(tabId, host, normalisedTitle)`
and an `obsKey` character rule. **Dropped.** A hash of a title, stored on disk in
`storage.local`, is still a title-derived value: short titles are brute-forceable from a
word list, and it contradicts the project's own invariant 1. There is no salt that fixes
this, because any salt stored beside the hash is available to whoever reads the hash.

Instead:

- `current` becomes `{ segmentSeq, tabId, host?, class, reason, since }` (DATA_MODEL v1.5).
  A `ReasonCode` is an enum, not a title-derived value, so D-028 permits it.
- The dedup key (which does contain the title) lives in the shell's memory and dies with
  the SW evaluation.
- After an SW restart the first observation per tab finds no in-memory key and reaches the
  reducer, where the "same context" rule above absorbs it. Cost: one extra reduce. Benefit:
  no title-derived byte is ever written.
- Nothing was released, so no migration is needed: an old-shaped `session.active` fails the
  strict validator and is ended as corrupt (`stale_pause`), which is the existing path.

## 4. Incognito (AC-21, T4)

- Default `incognitoMonitoring: false` → private tabs produce **no** events at all; the
  pipeline drops them at step 2, before any normalisation.
- When the user turns it on in Chrome *and* in Focus Buddy: `ephemeral` observations have no
  host, no `volatile`, never update `lastRelevant` or overrides, never reach an override
  prompt, and the snapshot label is the message-bank string for a private window.
- `chrome.extension.inIncognitoContext` is not used; the tab's own `incognito` field is.
- The test is an all-stores scan: after a scripted private-window session, no store holds
  the private host, and every private segment has no `host`.

## 5. Injection adapter and R7

One adapter, `src/shell/adapters/inject.ts`, is the only place that calls
`chrome.scripting.executeScript`.

- It `await`s `readyHardened` (SECURITY R7) before the first injection in an SW evaluation.
  The storage access level resets on browser restart, so an injection racing `harden()`
  could expose `storage.session` to an untrusted context.
- It checks the optional host permission with `chrome.permissions.contains` first, and
  returns `permission_missing` rather than throwing.
- It never injects into an excluded, internal or incognito tab.
- Day 09 ships the adapter and its guard tests. **Corrected Day 14 (D-058): the overlay
  content is Day 16, not Day 14.** The roadmap's Day 14 row is the integration review and
  its Day 16 row is the content-script overlay, so the overlay bundle and this adapter's
  wiring into the service worker go to Day 16, with the overlay they inject. The AC-10
  network test (Day 05 F4) that watches the *tab's* own requests therefore also waits for
  Day 16; Day 14 makes AC-10 real for every context that exists today.

## 6. Deletion steps 1–3 and 7 (DATA_MODEL §6)

`data.deleteAll` gains the engine-side steps in front of the storage steps already built:

1. Set the session to ENDING with reason `deleted_all`, **no summary**. The reducer's end
   path always emits `BuildSummaryAndPurgeRaw`, so there is no reducer route to "ENDING with
   no summary": the flow writes the ENDING record directly through the active repository,
   inside the engine queue, and step 5 then removes it.
2. Clear every alarm by name, every `fb.*` notification by id, the badge, the action title,
   and the context-menu state.
3. Remove any overlay (best effort per tab, only where injected) and close the offscreen
   document if one is open.
   Steps 1–3 all run **inside the engine queue**, and step 1 also closes the observation gate
   and clears the dedup memory, so nothing depends on the ENDING write alone.
   … then the existing steps 4–6 (`deleteAllStorage`).
7. Reply with `canRevokeHost: true` when the optional host permission is held, so the page
   can offer a revoke button. `permissions.remove` needs a user gesture, so the SW never
   calls it.

Every step is attempted even if an earlier one failed; the reply lists the failed steps.
The engine runs steps 1–3 inside the queue, so no in-flight observation can re-open a
session mid-deletion (the delete epoch, DATA_MODEL §8.1, covers the storage side).

## 7. Diagnostics

Error codes only (ARCHITECTURE §10), appended to `diag`:
`E_OBS_RESOLVE` (a Chrome call in `resolve()` rejected), `E_OBS_MALFORMED_URL`,
`E_FX_SEGMENT` (a segment write really failed; v1.0's `E_OBS_SEGMENT_WRITE` is removed,
because a declined close also means "already closed", which is success),
`E_FX_SEGMENT_STALE` (a close named a `seq` that is not the last open row: effects were lost),
`E_OBS_SUBMIT` (the engine refused or failed an observation; distinct from a rejected Chrome
call), `E_INJECT_NO_PERMISSION`, `E_INJECT_FAILED`,
`E_DELETE_STEP_<N>`. No code may embed a host, title or Chrome error message.

## 8. Acceptance criteria

| AC | How it is proven on Day 09 |
|---|---|
| AC-17 | Real Chrome, two windows: switching windows and tabs produces exactly one segment per switch, always for the focused window's active tab. Unit tests for the resolver with fake adapters |
| AC-18 | Unit: 50 identical title updates → one observation. A YouTube SPA navigation with the bare title "YouTube" → `placeholder`, then the real title → a second observation **and a second segment** (the reason changes, so it is not the same context) |
| AC-20 | Unit: with no session, every listener does zero Chrome calls after the single gate read, and `segments` stays empty. Real Chrome: a scripted browse with no session writes nothing |
| AC-21 | Real Chrome with a private window: off → no events; on → segments with no host, and an all-stores scan finds no private host |
| AC-10 | **Corrected Day 14 (D-058).** Day 14's scripted study session (`npm run e2e:study`, `docs/INTEGRATION_SPEC.md`) asserts zero requests from the service worker, every extension page and the offscreen document across a full session, with positive controls. The **content-script context is not covered**, because no content script exists yet; it arrives with the overlay on Day 16. The injection adapter's guards are unit-tested from Day 09 |

## 9. Explicitly not this day

The relevance classifier (ARCHITECTURE §5.3) is Day 11, and the drift evaluator (§5.4) is
Day 12. To keep the pipeline runnable and honest in between:

- The reducer takes `classify` from its context. Day 09 ships
  `classifyPreliminary` in `src/core/observation/classify.ts`, which implements §5.3
  steps 1–3 **only**: `EXCLUDED/excluded`, `EXCLUDED/internal`, `UNCERTAIN/placeholder`,
  `UNCERTAIN/ephemeral` for private windows, and otherwise `UNCERTAIN` with the new reason
  code **`unclassified`**.
- `unclassified` is added to `ReasonCode` with a comment naming Day 11 as its removal date,
  the same way `not_implemented` is handled in API_CONTRACTS.
- Day 09 therefore never produces `RELEVANT` or `LIKELY_IRRELEVANT`. Since UNCERTAIN alone
  never starts drift (D-004) and `lastRelevant` only moves on RELEVANT, no intervention can
  fire from an unclassified page. This is a deliberate safe default, not an oversight, and a
  test asserts it: no Day 09 segment carries `LIKELY_IRRELEVANT`.
- Known limitation, recorded deliberately: a user whose own subject is a sensitive one
  (ADHD, depression, immigration law, bankruptcy) has their searches excluded, so their
  focused minutes land in `excludedMin` rather than against a host. Privacy wins, but Day 12's
  timeline and summary wording must not then read as "you did nothing".
- Partially implementing steps 4–5 here (override, allowed host) was rejected: a classifier
  split across two days and two modules is how rules drift apart.
