# Day 16 `e2e:overlay` run logs — the primary evidence for AC-05 and B-021

Three of the six runs, kept because an S1 claim should not rest only on a summary someone
wrote about it. The suite's own author pointed out that the logs lived in session scratch and
would not survive a cleanup; these are copied out before that happened.

| File | What it is |
|---|---|
| `run3-defect-measured.log` | The overlay as first built. The S1 (B-021) measured: the overlay's life on a real page, **8 ms**. |
| `run4-adr0011-fix.log` | After ADR-0011. **10,026 ms, ended by a trusted Escape** — and the run that found B-028, the panel answer leaving the overlay standing. |
| `run6-final-green.log` | The final state: **105/105 checks, 6 named skips, exit 0**, after B-028, B-024 and the D-113 retarget. |

These are a **snapshot, not a regenerable artifact**: they record particular runs in Chrome
159.0.8154.113 on 2026-12-30, with the stated harness variance (a `dist/` copy whose manifest
promotes the two already-optional host patterns, `sw.js` and `overlay.js` asserted
byte-identical). Re-running `npm run e2e:overlay` produces new timings, not these.

Runs 1, 2 and 5 are not kept: 1 and 2 differ from 3 only in the suite author's own harness
bugs, which its reports list, and 5 is run 6 minus the retargeted check.
