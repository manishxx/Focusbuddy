# Day 16 — the Strict overlay, and three composition bugs

The product can now interrupt you on the page itself, not just in the corner of your screen. It
also spent most of this day being unable to, in three different ways, each of which was a
composition of separately-correct parts that nothing tested.

## What shipped

- `src/content/overlay.ts` — a closed shadow root in the top layer, `all: initial` at each element
  rather than on `:host`, the host box set inline with `!important`, a countdown, chip choosers, an
  inline stop confirm, and `isTrusted` checked on every click and key.
- Two-call injection (`inject.ts`, `adapters/overlay.ts`) with a single-use nonce minted before
  call 2 and bound to the tab and the document. The page cannot read it — **measured**, not assumed
  (D-106): invisible by all five routes, with a control proving the reader could see a page's own
  expando.
- `adapters/overlayLifecycle.ts` — the overlay's lifetime as its own module, every dependency
  injected, because a timer that writes `dismissed` into someone's record is exactly the thing that
  fails quietly and is found weeks later.
- **ADR-0009**: the deliverable ceiling becomes a channel *set*. An overlay at level 3 arriving
  before a sound at level 2 is not expressible as an integer.
- **ADR-0010**: the user's mute and the hourly cap outlive the session. The cap is derived from
  records that already exist; no new field.
- **ADR-0011**: an overlay stays up until the person answers it, the clock answers for them, or the
  session stops being ACTIVE.
- `tests/e2e/overlay.mjs` — the acceptance evidence, and the only thing that caught the two worst
  defects of the day.

## The day's actual story

**The overlay as first built could not be answered by anybody.** A browser measured its life on a
real page at 6, 8 and 21 ms. `ShowOverlay` queues one `confirm`, `confirm` deletes `pending`, every
state notification calls `removeStale`, and `removeStale` kept an overlay only while a level-3
`pending` stood. Each line correct, each line tested, the composition untested — and
`lifecycle.test.ts:246` **asserted** the broken behaviour, in good faith, with a clear comment.
That is why 2,494 passing tests were silent about a feature nobody could use.

The root cause was mine: `pending` means "a delivery has been attempted", never "the user has not
yet answered". Levels 0–1 never exposed it because a badge, a panel line and an OS notification are
all fire-and-forget. The overlay is the first channel with a presence to reconcile at all.

Then it happened twice more, both times inside the fix:

- **B-024** — `engine.ts` subtracted the undetermined channel set correctly and `sw.ts` produced it
  wrongly, because `lastObservation` had one writer and no reader ever cleared it. The test that
  should have caught it injected the set straight into the engine and never touched the code that
  builds it. Found by the independent reviewer.
- **B-028** — `createResponder` is one implementation *instantiated twice*, and D-104's hook went
  on one instance. An intervention answered in the side panel left its overlay standing. **The
  surface ADR-0011 names first was the one surface the fix did not reach**, and a comment of mine
  said otherwise in plain words. Found by the e2e, *after an independent code review of the same
  change had just missed it*.

## Verification

- `npm run ci` **exit 0**: 88 files, **2,515 unit tests**, both manifest checks, both secret scans,
  a clean build.
- `e2e:overlay` ran five times in Chrome 159. The number the day turns on:

  | run | build | overlay's measured life | ended by |
  |---|---|---|---|
  | 1–3 | as first built | **21 ms / 6 ms / 8 ms** | `removeStale` |
  | 4 | ADR-0011 | **10,026 ms** | a trusted Escape — the person |
  | 5 | + D-112 | **10,013 ms** | a trusted Escape — the person |

- **AC-05 holds through the product** from run 4: countdown, a trusted click during it that settles
  nothing, `overlay.countdownDone` at zero with the overlay still up, trusted Escape. The Escape
  doubles as the positive control for the click check.
- **Negative controls I ran myself:** reverting each of B-015…B-018 fails 4, 4, 2 and 2 tests;
  reverting B-028's one-line thread-through fails the new router-path test in 5 ms.
- **Not evidenced, and said so:** B-024 has no unit test — `sw.ts` registers listeners on import
  and cannot be loaded under vitest, the same wall that keeps B-019 undemonstrable — and the e2e's
  own author stated *before* its run that its B-024 checks are consistent with the fix and cannot
  prove it.

## What this day is really about

Twelve decision rows (D-104…D-113, with D-102 and D-103 before them) and eight bug rows. Of the
day's defects, **three were compositions of correct, individually-tested parts**, and **two were
true-sounding comments of mine standing in for a check**. Every control that mattered was run by
someone other than whoever wrote the thing it tested, and five separate agent reports corrected the
architect on something — twice proving an assertion I had specified could not be written at all.

The thing worth carrying into Day 17: a feature assembled from separately-tested correct parts is
not tested, and AC-05 promises something a *person does*. Only something driving the product end to
end could notice that the person never gets their chance.
