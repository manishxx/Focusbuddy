# Day 17 e2e logs — a snapshot, not regenerable

Three runs kept because they hold measurements nothing else records.

| file | what it is |
|---|---|
| `overlay-run1.log` | `e2e:overlay` final: **114/114 checks, 5 named skips, exit 0**. Day 16 ended at 105/105 with 6 skips; two of those skips are now measured checks and one new one (audibility) was added. |
| `alerts-run5.log` | `e2e:alerts` final: **98/98 checks, 5 named skips, exit 0**, from 81/81 with 4. Holds the day's headline measurement — a real level-2 record in Chrome whose `deliveredVia` is `[badge, panel, notification, sound]`, with `createDocument` called with `reasons: ["AUDIO_PLAYBACK"]` and the offscreen document answering `{ok: true, contextState: "running", pitchHz: 523.25, tone: "chime"}`. |
| `alerts-baseline.log` | **The control that settles ownership of D-126.** The *unmodified* Day 16 suite (`git show a1e0c59:tests/e2e/alerts.mjs`) against today's `dist`: **72/81, exit 1**, the same nine checks failing at the same place. This is what proves `e2e:alerts` was red from Day 16's own feature commit and not broken by Day 17's retarget. |

Counts and exit codes in this table were re-verified by the architect by grepping these files,
not taken from the implementer's report.

**A test cannot hear anything.** Every audio check here asserts one of four facts: the document
was created with the right reason, the message reached it, an `AudioContext` reached `running`,
and what `deliveredVia` says. Whether a sound is *audible*, and whether it is gentle enough for
the person it is aimed at, is an owner check — AUDIO_SPEC §6, skipped by name in both suites.
