# Day 17, Session C — the evidence, and the notice with nothing behind it

**Date:** 2027-01-01 · **Orchestrator:** Claude Opus 5 (tier 1; per D-002 the exact version is what
`/model` was set to and the tooling does not report it) · **Branch:** `feat/day-17-audio`

## What this session was for

Session B ended green on `npm run ci` with the sound implemented and `ladderCapped` retired. This
session produced the acceptance evidence, ran the independent review, and — as it turned out — found
that the feature was reachable by the product and not by a person.

## The order things happened in, because it matters

1. **The e2e retarget (D17-C2).** Both suites asserted contracts Day 17 replaces (D-116). The
   implementer retargeted them, refused twice to retarget the underlying *contracts* — correctly,
   those are the architect's (D-102, D-113) — and found D-126 on the way.
2. **D-126, which is not about Day 17.** `e2e:alerts` had been red since Day 16's own feature commit
   and Day 16 never ran it. The implementer proved ownership with the unmodified Day 16 suite against
   today's `dist` (72/81, exit 1, the same nine failures) and **withdrew its own earlier hypothesis**
   that its work caused the timing. I verified the tree independently: `git log -S carriedPolicy`
   puts `carriedPolicy` and `lastDeliveredAt` in `2be8316`. **Nothing false had been claimed** — the
   Day 16 records name only `e2e:overlay` — so the hole was entirely in what went unsaid. AGENTS.md
   gained the rule.
3. **My own staging mistake (D-125),** in the same hour: `git add -A` swept the e2e implementer's
   half-finished file into a commit labelled `docs(day17)`. Not amended; rule 7 applies to my
   mistakes too. AGENTS.md gained the staging rule.
4. **The independent review (D17-C1)** — a third agent, neither implementer, per rule 2. It ran
   **12 negative controls of its own** against `src/` rather than trusting either implementer's
   reported output, restored each byte-exactly, and re-ran both e2e suites itself. **Every control
   bit.** It returned **CHANGES REQUESTED** on one finding.
5. **D-131, the finding.** `notice.sound_disabled` — added this day to replace
   `alert_channel_unavailable` on the argument that from today the only way the sound is missing is
   that the user turned it off — **cannot be raised in a shipped build, because nothing in the UI can
   turn it off.** I verified by grep before acting: `prefs.sound.enabled` defaults true, the only
   `prefs.update` call site in `src/ui` sends `{overlay: patch}`, and `Sound.tsx` rendered one
   control. So the day retired a dead notice code and shipped another, which is the exact defect
   D-114 had cited eleven rows earlier.
6. **The controls (D-131's fix),** built by a fourth agent: enable checkbox, tone radio group,
   volume slider. Chosen over amending the documents to say "written but unreachable".
7. **D-134, found by that implementer** being asked to confirm a coverage figure with a command that
   could not produce it: `src/ui/options/**` is absent from `vitest.config.ts`'s coverage `include`,
   so `perFile: 80` had never measured the options page. Gate change, signed off, measured first.
8. **Both e2e suites re-run** after the controls landed, per the rule this day wrote.

## Gates, all run by me in this session

| Gate | Result |
|---|---|
| `npm run ci` | **exit 0** — 95 files, 2,661 tests, 237 strings, `check:manifest` PASS (src + dist), `check:secrets` PASS (406 files; 16 in `dist`), clean build |
| `e2e:alerts` (run 6, after the controls) | **98/98 checks, 5 named skips, exit 0** |
| `e2e:overlay` (run 2, after the controls) | **114/114 checks, 5 named skips.** Exit code **not captured** — I detached the run with `&`, so the harness reported the launching shell's status and not the suite's. The summary line and zero failed checks are the evidence; the exit status is not, and I am not claiming it |
| Audio assets in `dist` | **0** |
| Coverage after D-134 | `Overlay.tsx` 88.88 % lines, `Sound.tsx` 98.36 %, gate green |

The five `FAILED` substrings in `overlay-run2.log` are diag-code strings (`E_INJECT_FAILED`) inside
JSON dumps and the text of the B-023 finding, not failed checks. Checked rather than assumed.

## What this session established that nothing else had

**Session D of `overlay.mjs` measures the thing the controls exist for.** A Strict session with the
sound switched off is told `sound_disabled` **before it has delivered anything** (`sessionCount: 0`),
in the message bank's own words rather than the retired "aren't in this version yet" — which is
D-117's timing fix, visible in a browser. Session S confirms the other half: with the sound back on
and the overlay working, Strict's ladder has no hole, so nothing is said at all, and no diag code
either, so the silence is the gate's and not a suppressed sentence.

## What this session did NOT establish

- **Audibility, and SD-11's two owner checks.** A test cannot hear anything; both suites skip it by
  name. The re-test was redesigned this day to change one variable at a time and to record *which*
  position in the run was missed rather than how many.
- **`renderTone`'s handover to Web Audio** is unasserted by any unit test — the honest consequence of
  the plan/render split. The chain is proven to `contextState: "running"` and no further.
- **B-019**, which did not fall out of the `channelFacts` extraction: the `permissions.onRemoved`
  handler stays in `sw.ts` and is still unimportable under vitest. The implementer said so plainly
  rather than claiming it. Carried as D17-B9, and **widened by this day's own B-024 fix** (D-132),
  with the new mechanism written onto the row so Day 18 does not start from the Day 16 one.
- **The `<dialog>` contention fallback**, which Chrome 159 will not let a test reach: it stacks modal
  dialogs, so `showModal()` does not throw. Reported as a FINDING rather than passing quietly.
- **B-023**, re-observed in this run. Still the highest-severity untriaged row in the tracker.

## The honest summary of my own part

Five of this day's records are corrections to things I wrote: D-114 and D-117 (spec claims that
outran the code), D-120 (a diagnosis I corrected one turn later), D-125 and D-133 (two false commit
labels on one branch, found by two different agents), D-129 (a comment I left standing in a function
I was editing), and D-131 (a notice I shipped with nothing behind it while citing, in the same day's
log, the rule against exactly that).

Three rules now in AGENTS.md were each written after I personally broke the thing they describe.
What found all of this was not review-by-reading: it was briefs that sent reviewers to read the
product against the contract, and a negative control required on every assertion.
