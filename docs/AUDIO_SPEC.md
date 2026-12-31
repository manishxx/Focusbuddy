# The level-2 sound — v1.0 (Day 17, draft for Session A)

> **Status: draft.** Written during Day 16's verification window. Day 16 is not merged, and
> nothing here may be implemented until it is. Two facts below depend on the Day 16 review
> coming back clean; they are marked where they do.

## 0. What already exists, and is not being re-decided

- `prefs.sound` is `{ enabled: boolean; tone: SoundTone; volume: number }`, validated since
  Day 03 (`validate.ts:386`, volume clamped 0–1), with `SoundTone = "chime" | "soft" | "bell"`.
- `src/offscreen/offscreen.{html,ts}` exists as a stub whose only line refuses async
  responses. The `offscreen` permission is already in `src/manifest.json:38`.
- `sw.ts` already closes the offscreen document on "Delete all data" (DATA_MODEL §6 step 3).
- `label.playSample` — "Play sample sound" — has been in the message bank since Day 04 and
  has never been wired to anything.
- `RUNG_CHANNELS[2]` is `["sound"]` (ALERT_SPEC §2, ADR-0009). Level 2 is the only rung that
  names it.

So Day 17 is not a new feature so much as the filling-in of a hole the product has carried
since Day 03, and which ADR-0009 has been routing around ever since.

## 1. Why this day matters beyond the sound itself

**`"sound"` is currently absent from every shipped channel set**, which is the single fact
behind three of Day 16's defects:

- **B-015 / D-098** — the ladder notice named the sound in every build because no build had
  one, so `overlay_disabled` was unreachable and D-096 was inert the day it was ruled.
- **D-109** — `ladderCapped` conflates "the top rung is unreachable" with "some rung is
  unreachable". With the overlay working, Strict's ladder has a **hole at rung 2**, not a
  cap, and `ladderCapped` has no vocabulary for that.
- **B-022 / D-105** — the session-start ladder notice fires for every Strict session, and
  what it says is only accidentally harmless.

**Day 17 dissolves all three rather than patching them.** Once level 2 is deliverable,
Strict's ladder has no hole, the session-start site falls silent of its own accord, and
`overlay_disabled` becomes reachable *by design* instead of by the accident of a missing
sound. D-109 is explicit that this is the intended resolution and that patching
`ladderCapped` first would be the wrong order.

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

## 3. The offscreen document's lifetime

MV3 service workers cannot play audio: there is no `Audio` constructor and no
`AudioContext` in a worker. The offscreen document exists for exactly this and is created
with reason `AUDIO_PLAYBACK`.

**Created on demand, closed when idle.** Chrome allows one offscreen document per extension
and `createDocument` rejects when one is already open, so creation is "create, and treat
'already exists' as success" — the same shape as `inject.ts`'s guards, and for the same
reason: the honest answer to a race is to tolerate it, not to check first and then act on a
fact that may have changed.

It is **not** kept open. An always-open offscreen document is a persistent background page
by another name — the thing MV3 removed — and for a product whose whole promise is "without
feeling watched", leaving an audio context running on someone's machine between check-ins
is the wrong default even though nobody would see it. A check-in's sound is under a second;
the document closes after a short idle, and the cost of re-creating it is paid by a
delivery that is already seconds in the making.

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
false removes `"sound"` from the channel set, which makes level 2 clamp with a notice — and
*that* notice is now the actionable kind, because turning the sound back on is something the
user can do.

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
6. The offscreen document is created with reason `AUDIO_PLAYBACK`, is closed when idle, and
   a second concurrent delivery does not fail on "already exists".

> **The limit, named rather than discovered later (the D-095 discipline).** *A test cannot
> hear anything.* An e2e can assert that the offscreen document was created with the right
> reason, that the message reached it, that an `AudioContext` was constructed and reached
> `running`, and that `deliveredVia` says what happened — and that is the whole of what
> automation can establish. **Whether the sound is actually audible, and whether it is
> gentle enough for the person it is aimed at, is an owner check and goes on the owner list
> on day one rather than being quietly folded into a pass count.** Day 16 shipped an overlay
> that mounted correctly and lived 8 ms; "the machinery ran" is not "the person was served".
