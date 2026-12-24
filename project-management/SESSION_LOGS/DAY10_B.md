# Day 10 — Session B: Attention implementation

**Agents/models:** Principal Architect (main session, **Claude Opus 5**) + one implementer subagent
(`model: opus`, exact version unknown, D-002), run twice: the build, then the D-035 round.

## Output
- `src/core/session/attention.ts` — the **only** place `attention` is computed. The validator
  cross-checks every stored `ActiveState` against it, so a second implementation would make its
  own records invalid. That is the right kind of guarantee: structural, not advisory.
- `src/shell/observation/attention.ts` — the 2 s unfocus debounce, timer injected.
- Reducer: the `focus` input, the reworked `idle` branch, `attentionSegment` (AC-19),
  `closeCurrent` for the pause routes, and the signal-filled `session.start`.
- Engine, ports and adapters: `SignalsPort`, `chromeSignals` (`idle.queryState` +
  `windows.getLastFocused`), the 15 s detection-interval clamp.
- `tests/e2e/attention.mjs` plus the `e2e:attention` script.

## Three design criticisms from the implementer, two accepted as changes (D-035)
1. **A session begun on an already-idle machine reported `ACTIVE_INPUT`.** `onStateChanged` fires
   only on a transition, and a profile that has had no input is already idle, so the start
   defaults lied until the next transition — and Day 12 would have counted those minutes as
   focused. Fixed: the engine fills both signals for `session.start`, with the defaults as a
   per-field fallback so a failed read never blocks a start.
2. **Nothing closed the open segment when a session paused**, so a row spanned the absence. Fixed
   on all three pause routes, including the browser-closed gap in startup reconciliation. Returning
   to ACTIVE resolves once, so the new segment is where the user is now, not where they were before
   the break. The implementer also judged, correctly, that the held row at the cap must still be
   closed — absorbing that close would leave exactly the row the ruling forbids.
3. **The "deterministic idle test" premise was only half true.** Accepted as written rather than
   softened: the dependable lever is the startup re-read after a scripted restart.

## Platform fact V9, now in ARCHITECTURE §13
Headless `chrome.idle` **always reports `idle`** — at launch, at 15 s, at 1,800 s, and after
synthesized CDP input — so `onStateChanged` never fires and an attention *transition* cannot be
exercised headlessly at all. Before D-035 the e2e only saw a transition because the start defaults
disagreed with reality, which is to say: because of the bug. Recorded so a future day does not
rediscover it by writing a test that looks deterministic and is not.

## My own probing: one suspicion, dismissed with a reason
A back-dated `idle` event does not move `attentionSince` backwards, because the reducer floors it
at the previous `attentionSince` (D-023's monotonic rule). In principle that starts the 30-minute
idle clock up to `idleThresholdSec` late. I probed it and then dismissed it: the floor only differs
from the back-dated value when the previous attention change is *more recent* than the back-dated
moment, and Chrome cannot emit that order — it reports `idle` only after the threshold with no
input, and a focus change is input. Recorded so nobody re-derives it.

Everything else I probed behaved: a session started on an idle machine derives `IDLE` at once;
`locked` outranks an unfocused window and an `active` idle signal falls back to
`BROWSER_UNFOCUSED` rather than to `ACTIVE_INPUT`; the auto-pause fires at exactly
`attentionSince + 30 min`; a pause emits `CloseSegment` as its first effect and clears `current`;
a resume leaves `current` empty so the re-resolve opens a fresh segment.

## Next action
Session C: independent review by a subagent that did not write this code.
