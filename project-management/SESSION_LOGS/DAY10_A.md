# Day 10 — Session A: Attention and idle design

**Agents/models:** Principal Architect. Main session on **Claude Opus 5**.

## Output
[docs/ATTENTION_SPEC.md](../../docs/ATTENTION_SPEC.md) v1.0 (D-034): the two raw signals and the
derived attention state, the event table, the 2 s unfocus debounce, segments on attention change
(AC-19), the auto-pause interplay, and an explicit "not this day" for the drift accumulator.
DATA_MODEL → v1.6; ARCHITECTURE §5.1.1 and §13 V7 point at the new spec.

## Decisions (D-034)
- **`attention` is derived by severity** — locked > idle > unfocused > active — from two raw
  signals now stored in `ActiveState`, not from whichever event arrived last. The last-event
  model would have reported `ACTIVE_INPUT` for a locked screen the moment focus returned, which is
  exactly the untruth this state exists to prevent.
- **A new `{kind: "focus"}` input** gives Day 09's orphaned `focusChanged(false)` somewhere to go
  and makes `BROWSER_UNFOCUSED` reachable from a real event for the first time.
- **Losing focus is debounced by 2 s, regaining it is immediate.** V7 (does `WINDOW_ID_NONE` flap
  when the side panel takes focus?) is still unverified, so the debounce stays until M20 says
  otherwise. Observation still stops the instant focus is lost: stopping is cheap and reversible,
  while reporting an absence is a claim about the user.
- **An attention change closes and opens a segment**, like a context change, so idle and locked
  minutes are finally separable (AC-19). Same cap-absorb rule as observations.
- **`BROWSER_UNFOCUSED` has no auto-pause rule.** The user is at the machine.
- **No test may assume the machine is in use.** Compare against `chrome.idle.queryState` — the
  Day 07 F1 lesson, where an e2e passed for me and failed on the reviewer's idle machine.

## Next action
Session B: implementation, delegated to an implementer subagent with the spec as its contract.
