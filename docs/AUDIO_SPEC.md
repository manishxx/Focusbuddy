# The level-2 sound — v1.1 (Day 17, Session A)

> **Status: accepted for Day 17.** Day 16 is merged (`a1e0c59`, Actions run #16 green).
>
> **v1.1 rewrites v1.0 against `docs/FEASIBILITY.md`, which v1.0 had not read.** The draft was
> written during Day 16's verification window and invented envelope parameters for a sound
> whose parameters had **already been measured with the owner listening on Day 2**. Everything
> it guessed at is replaced below with what was measured, and four requirements it missed
> entirely are now in it. This is the rule about the repository being the source of truth
> earning its place: the draft was not wrong so much as uninformed, and it was uninformed
> because it was written from reasoning rather than from the file.

## 0. What already exists, and is not being re-decided

- `prefs.sound` is `{ enabled: boolean; tone: SoundTone; volume: number }`, validated since
  Day 03 (`validate.ts:386`, volume clamped 0–1), with `SoundTone = "chime" | "soft" | "bell"`.
- `src/offscreen/offscreen.{html,ts}` exists as a stub whose only line refuses async
  responses. The `offscreen` permission is already in `src/manifest.json:38`.
- `sw.ts` already closes the offscreen document on "Delete all data" (DATA_MODEL §6 step 3).
- `label.playSample` — "Play sample sound" — has been in the message bank since Day 04 and
  has never been wired to anything.
- **Day 2 already proved this works and measured how.** FEASIBILITY item 10: the
  `AUDIO_PLAYBACK` document is created, `AudioContext` reaches `running` with no user gesture,
  and the gain value reads back. M7 went further and put the owner in the room. Those findings
  are the foundation of §2 and §3 and are not re-derived here.
- `RUNG_CHANNELS[2]` is `["sound"]` (ALERT_SPEC §2, ADR-0009). Level 2 is the only rung that
  names it.

So Day 17 is not a new feature so much as the filling-in of a hole the product has carried
since Day 03, and which ADR-0009 has been routing around ever since.

## 1. Why this day matters beyond the sound itself

**`"sound"` is currently absent from every shipped channel set**, which is the single fact
behind three of Day 16's defects:

- **B-015 / D-098** — the ladder notice named the sound in every build because no build had
  one, so `overlay_disabled` was unreachable and D-096 was inert the day it was ruled.
- **D-109** — the ladder gate conflated "the top rung is unreachable" with "some rung is
  unreachable". With the overlay working, Strict's ladder has a **hole at rung 2**, not a cap,
  and the gate had no vocabulary for that.
- **B-022 / D-105** — the session-start ladder notice fires for every Strict session, and
  what it says is only accidentally harmless.

**Day 17 was supposed to dissolve all three rather than patch them**, on the reasoning that
once level 2 is deliverable Strict's ladder has no hole and the session-start site falls
silent of its own accord. That was half right, and the half that was wrong is worth keeping on
the page.

> **What actually happened (D-117, D-119).** Making the sound deliverable dissolves D-109
> **only for a user who leaves the sound on.** Turn the sound off and the hole at rung 2 is
> back — and worse, the notice arrives *late*: the gate asked about the top rung only, found
> rung 3 deliverable, and skipped the session-start site entirely, so that user heard nothing
> until a rung-2 repeat had already been delivered as rung 1. The overlay-off user was warned
> before their first check-in; the sound-off user after one had arrived wrong.
>
> The implementer found it by writing the test at session start and reporting the failure as
> the product's rather than the test's. D-115 then made the fault sharp: the rule for **what
> to say** weighs every rung the user has given up, while the gate for **whether to speak**
> weighed only the top one. Those cannot both be right.
>
> So the gate became "is any rung of this mode's ladder undeliverable" — and since the engine
> needs the *set* of missing channels to name one, the gate now reads that set directly and
> the boolean is **retired** (D-119). The gate asks whether there is anything to say;
> `ladderNotice` answers what. Gentle is unaffected: its ladder is rung 1 alone, and rung 1 is
> the notification.
>
> **The lesson, since Day 17 is the third day running to learn it:** this day was planned as
> a feature that would make three old defects evaporate. Two of them did. The third needed
> the fix I had deferred on the grounds that the feature would make it unnecessary — and the
> feature made it *more* necessary, because a gate that speaks for more cases has more cases
> to get wrong.

## 2. Where the sound comes from: synthesis, not assets (needs an ADR)

The repository contains **no audio files at all**. Three tones are promised. The choice is
to ship assets or to synthesise.

**Decision: synthesise in the offscreen document with the Web Audio API.** Three short
oscillator-and-envelope recipes, one per tone, written in code.

Reasons, in the order they actually weigh here:

1. **Nothing to license.** Shipping three sound files means sourcing three sound files, and
   D-003 forbids new paid services without the owner's approval. A synthesised tone has no
   provenance question at all.
2. **Nothing enters the bundle that the gates would have to be taught to ignore.** The build
   verifier rejects remote-URL literals and the secret scan reads every text file; binary
   assets are a new category for both. A few lines of arithmetic are not.
3. **It matches the product's promise.** This is a tool for people who are already
   overstimulated. A soft sine with a slow attack and a long decay is the sound this product
   should make, and synthesis gives exact control over attack, decay and peak gain, which a
   file does not.
4. **ADR-0005's no-network boundary stays trivially true.** No fetch, no asset URL, no
   `web_accessible_resources` entry.

The three tones are then definitions rather than recordings — `chime` a two-note interval,
`soft` a single sine with the slowest attack, `bell` a fundamental with a decaying partial —
and `prefs.sound.volume` multiplies the envelope's peak gain, never the destination.

### 2.1 The envelope is not a matter of taste. It was measured (SD-11, M7).

v1.0 of this document proposed "a soft sine with a slow attack and a long decay", reasoning
from what the product is for. That reasoning was fine and the numbers were already known:

| M7 run | tone | owner heard |
|---|---|---|
| 1 | 0.4 s, same pitch each time, 1 s apart, **no fade** | **1 of 3** |
| 2 | 0.6 s **with fade**, **rising pitch**, 2 s apart | **6 of 6** |

So SD-11 is a requirement and not a preference, and Day 17 implements it literally:

- **each tone is at least 0.5 s long**, with a short fade-in and fade-out;
- **repeated tones use distinct, rising pitches**, never the same pitch twice;
- **repeats are at least 2 s apart**;
- **one shared `AudioContext` per offscreen document.** M7 found a fresh context per beep
  works too, but a shared one avoids unbounded contexts, which is the reason SD-11 names it.

A 0.4-second beep at a constant pitch is a thing this product must not ship, and we know that
because a person sat and failed to hear two out of three of them.

**Run 1's misses are recorded as unexplained** — perceptual blending or audio-device warm-up,
marked U on Day 2. **SD-11 assigns Day 17 the job of re-testing the first-beep miss**, which
is an owner check (§6) and the main reason this day has one at all.

## 3. The offscreen document's lifetime

MV3 service workers cannot play audio: there is no `Audio` constructor and no
`AudioContext` in a worker. The offscreen document exists for exactly this and is created
with reason `AUDIO_PLAYBACK`.

**Created on demand for each alert, and the code assumes it may already be closed** (SD-4).
Chrome allows one per profile and `createDocument` rejects when one is already open, so
creation is "create, and treat 'already exists' as success" — the same shape as `inject.ts`'s
guards, and for the same reason: the honest answer to a race is to tolerate it, not to check
first and then act on a fact that may have changed by the time you act.

**Chrome closes it after 30 seconds without audio** (FEASIBILITY item 10). v1.0 of this
document proposed that we close it ourselves "after a short idle"; that was an invention, and
an unnecessary one. We do not run a timer for something the platform already does, and the
reasoning v1.0 gave for not keeping it open — an always-open offscreen document is a
persistent background page by another name — is satisfied by Chrome's own behaviour.

### 3.1 The in-flight guard, which is a named known gap and not a new idea

FEASIBILITY item 10's recommendation and **known gap 4** are the same sentence twice: the
spike's `ensureOffscreen` has **no in-flight guard**, and two concurrent alerts must not both
call `createDocument`. Day 5's list of spike patterns that must not carry into production puts
it fourth.

So: a single in-flight promise, awaited by every caller, created once. Not "check whether it
exists, then create it" — that is the race, written out. The guard has to survive the document
being closed underneath it by Chrome's 30-second rule, which means the promise is cleared when
it settles rather than cached for the life of the worker.

This is the one piece of Day 17 that is already known to be a defect before any code is
written, which makes it the piece most worth a test that fails without it.

## 4. How a sound is delivered, and the one mistake not to repeat

`PlaySound` is an **effect with an outcome**, folded into the one `confirm`, exactly as
`ShowOverlay` is (D-093, D-088). The record must be able to say whether the sound really
played, which means asking the offscreen document and waiting for its answer before the
`confirm` is queued. A sound that Chrome refused and a sound that played are different
facts and `deliveredVia` must not blur them.

> **The mistake not to repeat, stated here because it cost Day 16 its merge.** A sound is
> **fire-and-forget**: it ends by itself in under a second. It must therefore **never** be
> reconciled against session state — no `removeStale` analogue, no "the state says there
> should be no sound". ADR-0011 exists because the overlay's on-screen presence was
> reconciled against `pending`, which means "a delivery was attempted" and never "the user
> has not answered yet". The overlay needed reconciling because it *persists*. The sound
> does not persist, so the only correct amount of reconciliation is none. If a future day
> adds a looping or repeating sound, that day reopens this paragraph and ADR-0011 with it.

Mute (ADR-0010) suppresses the sound, as it suppresses the overlay. `prefs.sound.enabled`
false removes `"sound"` from the channel set, which makes level 2 clamp with a notice.

> **Correction, made during implementation (D-114, D-115).** This paragraph first ended
> "*and that notice is now the actionable kind, because turning the sound back on is something
> the user can do*" — asserting a consequence while leaving the thing that produces it
> untouched. The implementer found it: nothing in the repository made that notice actionable.
> `notice.alert_channel_unavailable` reads **"Check-in sounds aren't in this version yet"**,
> and from today the only way the sound is missing is that the user switched it off — so the
> sentence does not merely fail to help them, it tells them something false about their own
> setting. `sound_disabled` is added, and `alert_channel_unavailable` is **retired**, because
> after today no path can raise it truthfully.
>
> And the consequence I had not followed through: **D-098's branch ordering expires with it.**
> It ordered overlay before sound on the grounds that the sound's sentence was the
> non-actionable one. With both actionable that reason is void, so the rule is restated —
> **the sentence names the highest rung the user has given up** — which gives the same order
> for a reason that does not depend on any channel being unimplemented.

> **Second correction, made during the independent review (D-131) — the first one was right
> about the sentence and wrong about the user.** Both paragraphs above say the only way the
> sound is missing is that the user switched it off. There was **no way for a user to switch
> it off**: `prefs.sound.enabled` defaults true, and nothing in `src/ui/**` ever wrote
> `prefs.sound` — `Sound.tsx` rendered one control, the sample button. So `sound_disabled`
> was, on the day it replaced `alert_channel_unavailable`, **a code the panel renders and
> nothing can honestly raise** — the exact phrase D-114 used to retire the code before it.
> The tests all pass and every one of them writes the preference from a fixture, which is
> why only a reviewer reading the UI against the contract found it. **The controls — enable,
> tone, volume — ship the same day, so these paragraphs are true as written rather than
> amended to say "written but unreachable".** §6.2's acceptance criterion is only
> user-reachable from that commit onward; before it, the code path was proven and the
> criterion was not.

**Sound is never "undetermined"** in B-022's sense. Its availability is knowable without a
page: the preference, plus whether the offscreen API is there. Only the overlay has a
per-page answer, so `undeterminedChannels()` keeps its narrow rule and gains nothing.

## 5. What this day must not do

- **No microphone, ever, on any path.** The offscreen document's reason is `AUDIO_PLAYBACK`
  and nothing else. This is the clearest line in the whole product: a tool that watches for
  drift and can also listen to a room is not the tool this is. No `getUserMedia`, and a lint
  rule banning it across `src/**` the way `fetch` is already banned.
- No sound on anything but a level-2 check-in. Not on session start, not on a break ending,
  not as feedback on a button. The sample in options is the one exception and is explicitly
  user-initiated.
- No sound while the ladder has not reached rung 2. A sound is an interruption and the
  ladder is the whole argument for interrupting gently.

## 6. The acceptance bar, with its limit stated

1. A level-2 check-in on a real drift plays a sound and records `deliveredVia` naming
   `"sound"`; a refused one records the notification alone and raises the notice.
2. `prefs.sound.enabled` false clamps level 2 to level 1 with the actionable notice.
3. A mute suppresses it.
4. The options sample plays on a user gesture and is recorded nowhere.
5. **Strict's ladder has no hole:** with the sound present and the overlay on, no ladder
   notice is raised at session start at all, and no diag code either. *(This is the
   assertion the Day 16 implementer already wrote as "Day 17's shape"; it passes today and
   must still pass when the sound is real.)*
6. The offscreen document is created with reason `AUDIO_PLAYBACK`, and a second concurrent
   delivery does not fail on "already exists". *(This criterion first read "is closed when
   idle" as though the product closed it. It does not, and nothing in the repository
   asserts it: **Chrome** closes the document after ~30 s without audio, §3's whole point,
   and the product's only obligation is to assume it may already be gone. Corrected after
   the independent review named it as stated-but-unmeasured. The in-flight guard's
   `finally` clear is what makes the product survive that close, and control D2 —
   caching the creation promise for the worker's life — fails the test that pins it.)*

> **The limit, and it is not a new observation — Day 2 wrote it down.** FEASIBILITY M7 ends
> with the sentence **"`ok: true` from the audio API does not prove the user heard it"**, and
> M3/M6 found notifications created without error that never appeared on screen at all. Day 16
> then relearned the same lesson the expensive way, with an overlay that mounted perfectly and
> lived eight milliseconds. *A test cannot hear anything.* An e2e can assert that the offscreen document was created with the right
> reason, that the message reached it, that an `AudioContext` was constructed and reached
> `running`, and that `deliveredVia` says what happened — and that is the whole of what
> automation can establish. **Whether the sound is actually audible, and whether it is
> gentle enough for the person it is aimed at, is an owner check and goes on the owner list
> on day one rather than being quietly folded into a pass count.**
>
> Two owner checks, then, and SD-11 assigns the first to this day:
>
> 1. **Re-test the first-beep miss — and M7 cannot be the design of the re-test.** Run 1's
>    owner heard 1 of 3, run 2's heard 6 of 6, and **run 2 changed duration, fade, pitch and
>    gap all at once**: four variables, one result, which is why the misses are still marked U
>    and why simply re-running run 2 would settle nothing. The implementer pointed this out
>    about the check as first written here, and it was right. Two experiments, varying one
>    thing, **recording which position in the run was missed rather than how many** — "1 of 3"
>    is the datum that cannot be interpreted:
>
>    - **a.** Six tones, rising pitch, 2 s apart, **after at least a minute of silence**. This
>      isolates warm-up: first missed and the rest heard means warm-up.
>    - **b.** Six tones, **one pitch**, 2 s apart. This isolates blending at the gap SD-11
>      chose: later ones missed means the gap alone is not enough.
>
>    **A new reading of the old data, which nobody had drawn:** run 1 was one pitch, 1 s apart,
>    and 1 of 3 was heard. Warm-up predicts losing the *first* and keeping the rest; blending
>    predicts keeping the first and losing what follows. Run 1's own numbers fit blending, so
>    the envelope probably did fix it. Three trials is not proof, but it is a reason to expect
>    experiment (a) to come back clean.
>
>    **The mitigation, if it does turn out to be warm-up, is already in the recipes**: every
>    tone starts at exactly zero gain and rises over 20–180 ms, so a device that is still
>    waking loses silence rather than tone. Lengthening `fadeInSec` stays inside SD-11 and is a
>    one-number fix. **Pre-warming with a silent priming tone is refused**: a zero-gain
>    oscillator still counts as audio for Chrome's 30-second rule, so priming early enough to
>    matter would keep the offscreen document alive between check-ins — a persistent background
>    page by another name, which §3 refuses on purpose.
>
> 2. **Is it gentle enough** for the person it is aimed at, at the default volume.
