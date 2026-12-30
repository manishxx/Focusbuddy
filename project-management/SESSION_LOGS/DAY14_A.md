# Day 14 — Session A (plan and design)

Date: 2026-12-29. Model: Claude Opus 5 (main session, architect). Tokens/cost: unknown.

## What this session decided

**1. What Day 14 actually is (D-058).** Three places in the repo described Day 14 and two of
them were wrong. `30_DAY_ROADMAP.md` row 14 is "Integration: integration review, panel ↔
session ↔ monitor, full scripted study session"; its row 16 is the content-script overlay.
But `TASK_BOARD.md` carried "Day 14: wire `src/shell/adapters/inject.ts` into the SW with
the overlay bundle; AC-10 network-silence test", and `OBSERVATION_SPEC.md` §10's AC table
said "AC-10 | Deferred to Day 14 with the overlay bundle" — both written on Day 09, when
the day numbering around the overlay had not settled.

The roadmap is the day definition. Doing the overlay today would be building Day 16 early,
and AC-10's own wording ("zero network requests during a full scripted session") asks for a
session, not an overlay. Both notes are corrected in place, with the correction visible
rather than quietly swapped, and the consequence is written down where it will be read:
**AC-10 can be made true today for the service worker, every extension page and the
offscreen document, and cannot be made true for the content-script context, because there
is no content script.** F-024 therefore ends the day at `TESTED` with that gap named, not
`DONE`.

**2. The seams.** I read the pipeline end to end looking for the places that unit tests
cover from both sides and no test crosses. There are seven (INTEGRATION_SPEC §1): the
panel's own envelope through the router's sender validation; the engine's published
snapshot against what the panel actually draws; a real tab switch reaching the status line;
the drift accumulator fed by real Chrome events instead of synthetic segments; the clock
the panel shows across a pause and a break; the summary computed from real segments; and
the network.

**3. What makes the run short, and what must not.** A session's floor is 5 minutes
(`LIMITS.plannedMinMin`), drift's floor is 60 s and recovery's is 10 s
(`validate.ts` §prefs). The thresholds are lowered to those floors through a preferences
write, read back through `prefs.get` so a rejected write fails the run. The clock inside
the extension is **not** stubbed: the engine reads `systemClock` and the reducer's own
elapsed-time guards are part of what is under test. The session ends with `session.stop`,
the realistic path, rather than waiting out a natural end.

**4. D-055 is landed first, in the builder.** Day 13 found that `UiSnapshot.endsAt` is not
frozen while PAUSED and repaired the panel locally; the `ON_BREAK` half could not be
repaired from the snapshot, because no `pausedAt` is published for it. `endsAt()` freezes
on `state === "PAUSED"` when the fact that matters is an **open pause**, which a break also
has. The fix changes the condition to the open pause and emits `pausedAt` for both states,
so `endsAt − pausedAt` becomes one rule rather than a special case, and the panel's
`remainingMsOf` loses its state test. Step 9 of the study session is the test that would
have caught the original fault.

## Delegation

- D14-B1 (the D-055 fix) and D14-B2 (`tests/e2e/study.mjs`) to two Tier 2 implementers,
  `opus` family, in parallel on disjoint files (AGENTS.md rule 4). B1 owns
  `src/core/session/{time,snapshot}.ts`, `src/ui/sidepanel/Session.tsx`,
  `docs/API_CONTRACTS.md` and the matching unit tests; B2 owns `tests/e2e/study.mjs` and
  `package.json`'s scripts block. B2 was warned that B1 is changing the clock under it.
- Both were told the spec may be wrong and that contradicting it is preferred to
  implementing a bug. On Day 13 that instruction is what caught three of my own errors.

## Records this session wrote

`docs/INTEGRATION_SPEC.md` v1.0; D-058; the two stale notes above; `TASK_BOARD.md` (Days
10–13 moved to Done, which had never been done, and the "Next" section still said Day 10);
`CURRENT_STATE.md` — whose "Last successful commit" still read `b0a572e` and whose GitHub
row still read run #10, both a day stale.
