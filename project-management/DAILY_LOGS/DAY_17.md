# Day 17 — the level-2 sound, and a notice nobody could raise

The product can now make a sound at rung 2. It spent the day discovering that three of the
things it said about that sound were false, and the last of them was false in exactly the way
the day had already congratulated itself for fixing.

## What shipped

- `src/core/audio/{tones,plan,index}.ts` — the tones as **data**. `planTone` works out every
  oscillator, gain point and start/stop time as a frozen value before any Web Audio node
  exists, so the arithmetic is testable in core with `types: []` and `lib: ["ES2023"]`. `chime`
  is a rising fifth over 0.70 s, `soft` 0.85 s with a 0.18 s fade-in, `bell` a fundamental plus
  a 2.76× partial over 0.90 s. The 2 s gap between repeats is held by **scheduling, not a
  timer**.
- `src/offscreen/{offscreen,protocol,player,render}.ts` — the offscreen document. `render.ts`
  copies the plan's numbers into Web Audio and contains no arithmetic of its own. Sender
  validation on the listener: same extension id, no tab.
- `src/shell/adapters/sound.ts` — the in-flight guard. One promise, awaited by every caller,
  cleared in `.finally` so it survives Chrome's own 30 s close. **Every** `createDocument`
  rejection is swallowed and the `sendMessage` round trip is the real test of whether the
  document is there, which is stronger than matching Chrome's error text.
- `src/shell/adapters/channelFacts.ts` — `sw.ts`'s observation facts extracted so they load
  under vitest with no `chrome` global. This is B-024's missing evidence, 16 days late (D-123).
- **ADR-0012**: synthesis over shipped assets, framed honestly as a ratification of what the
  Day 2 spike already did rather than as a fresh decision.
- `src/ui/options/Sound.tsx` — an enable checkbox, a three-way tone radio group and a volume
  slider. **This is the day's real ending** (see below).
- `ladderRungs(mode)` and `missingChannels(levels, channels)` in core; `ladderCapped` retired.

## The day's actual story

**It was planned as a feature that would make three old defects evaporate.** Two of them did.
The third needed the fix that had been deferred on the grounds that this feature would make it
unnecessary — and the feature made it *more* necessary (D-117).

Then the same pattern, one layer up:

**The day retired a notice nobody could raise, and shipped another one.**
`notice.alert_channel_unavailable` read "Check-in sounds aren't in this version yet". That is
true while no build has a sound and false the moment one does, because from then the only way
the sound is missing is that the user turned it off. An implementer caught it before it
shipped. `sound_disabled` was added, `alert_channel_unavailable` retired, and D-114 recorded
the reason in so many words: a code the panel renders and nothing can honestly raise is
"precisely the disease D-094 and B-015 are about".

**There was no way for a user to turn the sound off.** `prefs.sound.enabled` defaulted true,
the only `prefs.update` call site in `src/ui` sent `{overlay: patch}`, and `Sound.tsx` rendered
exactly one control. So `sound_disabled` was, on the day it replaced a dead code, itself a dead
code — found by the independent review reading the UI against the contract, not by any test,
because **every test of it passes and every one writes the preference from a fixture** (D-131).

The controls shipped the same day, so the documents are true rather than amended to say
"written but unreachable". Three preferences validated since Day 03 — `enabled`, `tone`,
`volume` — became reachable by a human for the first time, 14 days after the validator for them
was written.

## Tests and evidence

| Gate | Result |
|---|---|
| `npm run ci` | **exit 0** — 95 files, **2,661 tests**, 237 strings, both manifest checks, secret scans PASS (406 files; 16 in `dist`), clean build |
| `e2e:alerts` | **98/98 checks, 5 named skips, exit 0** (Day 15/16: 81/81, 4 skips) — re-run after the controls landed |
| `e2e:overlay` | **114/114 checks, 5 named skips** (Day 16: 105/105, 6 skips) — re-run after the controls landed. *Exit code not captured: I detached this run with `&`, so the harness reported the launching shell's status and not the suite's. The summary line and zero failed checks are the evidence; the exit status is not, and is recorded as not.* |
| Audio assets in `dist` | **0** — ADR-0012 honoured (`find dist -name "*.mp3" -o -name "*.ogg" -o -name "*.wav"`) |

**The measurement the day turns on**, read out of the log rather than taken from a report: a
real level-2 record in Chrome whose `deliveredVia` is `["badge","panel","notification","sound"]`,
created with `reasons: ["AUDIO_PLAYBACK"]`, the offscreen document answering
`{ok: true, contextState: "running", pitchHz: 523.25, tone: "chime"}`, and the level-1 record of
the same episode **not** claiming the sound. The positive control's second play came back
`pitchHz: 441, startSec: 2` — 392 × 9/8, and the 2 s gap, measured in a real browser.
`deliveredAtAtStart: []` confirms the carry fix.

**Negative controls.** The independent reviewer ran **12 of its own** against `src/` rather than
trusting either implementer's output, each restored byte-exactly: **every one bit.** The UI
implementer ran 8 more: 8 failures. Reverting the in-flight guard fails 3; the envelope to M7
run 1 fails 3; the pitch ladder to constant fails 7; `sessionEnded()` to a pre-D-110 no-op fails
exactly 4, with the control's own control ("a pause keeps the page") correctly not failing;
deleting the `prefs.update` call fails 12.

**`e2e:alerts` had been red since Day 16's own feature commit, and Day 16 never ran it** (D-126).
The unmodified Day 16 suite against today's `dist` gives 72/81, exit 1, the same nine failures —
so the tree, not the retarget. `git log -S carriedPolicy` puts `carriedPolicy` and
`lastDeliveredAt` in `2be8316`, Day 16's feature commit. Nothing false was claimed: DAY_16.md and
CURRENT_STATE name only `e2e:overlay`, and `npm run ci` does not run `e2e:*`. **The hole was
entirely in what went unsaid**, which is why AGENTS.md now carries the rule.

## What is NOT established

- **Whether the sound can be heard.** A test cannot hear anything and AUDIO_SPEC §6 says so in
  those words. Both suites skip it by name. SD-11's re-test of M7 run 1's unexplained
  first-beep miss is an owner check, redesigned this day to change one variable at a time and to
  record **which position** in the run was missed rather than how many.
- **Whether it is gentle enough at the default volume** for the person it is aimed at.
- **`renderTone` itself** — the handover to Web Audio — is unasserted by any unit test, the
  honest consequence of the plan/render split. The e2e proves the chain to `contextState:
  "running"` and no further.
- **B-019 did not fall out of the extraction.** The `permissions.onRemoved` handler stays in
  `sw.ts` and is still untestable; the implementer said so plainly instead of claiming it.
  Carried to Day 18 as D17-B9 — and **widened** by this day's own fix (D-132).
- **B-023** (IndexedDB writes failing after `data.deleteAll`) was re-observed in this day's
  overlay run. Already tracked S2, honestly scoped, not Day 17's — and still the
  highest-severity untriaged row in the tracker.
- **The `<dialog>` contention fallback is still unproven in a browser.** Chrome 159 stacks
  modal dialogs, so `showModal()` does not throw when the page already has one open, which was
  the route OVERLAY_SPEC §7 expected to reach the fallback. The suite reports this as a
  FINDING rather than passing quietly.

## The record of my own errors, which is most of the day

| # | What |
|---|---|
| D-114 | AUDIO_SPEC §4 asserted the clamp notice "is now the actionable kind" while leaving untouched the thing that produces it |
| D-117 | §1 claimed Day 17 *dissolves* D-109; it narrows it, and `ladderCapped` needed fixing today after all |
| D-120 | I recorded a vacuous test as a test-writing lapse; it was describing the product correctly and the product was not consulting the code it was about. Corrected one turn later |
| D-122 | My brief told an implementer to point tests at a closure inside the shell — following it meant duplicating it in the test file |
| D-125 | `git add -A` swept another agent's half-finished file into a `docs(...)` commit. D-089's fault through the staging door, the same hour an implementer told me it had noticed someone else in the tree |
| D-129 | `alertCopy`'s header still said level 2 is "never delivered in this build" — in the function I edited the day before, 20 lines above the comment I went in to clarify |
| D-131 | The day's central error: a notice with no control behind it, and two decision rows asserting a switch that did not exist |
| D-133 | `789e9f3 docs(day17)` carries the entire audio feature. D-125's fault through the type prefix instead |
| D-134 | The coverage gate has never measured the options page; `perFile: true` cannot protect a file absent from `include` |

Three rules now live in AGENTS.md that were each written after I personally broke the thing they
describe: formatting (D-089), staging (D-125), and which suites a change invalidates (D-126).
The type prefix joins the second of those today.

**What earned every one of these findings is the same thing:** briefs that sent reviewers to read
the product against the contract instead of reading the tests, and negative controls required on
every assertion. Nine of the ten tests in this project's "could not fail / claims more than it
checks" family were found by a control. The tenth was found by an implementer writing it, which
is the first time that has happened here.
