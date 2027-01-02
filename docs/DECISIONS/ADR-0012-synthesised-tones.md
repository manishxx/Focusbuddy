# ADR-0012 — The check-in sound is synthesised, not shipped

- **Status:** Accepted (Day 17, architect)
- **Relates to:** FR-I9, AUDIO_SPEC §2, FEASIBILITY item 10 / M7 / SD-11, ADR-0005 (no network)
- **Ratifies:** what the Day 2 spike already did, which had never been written down as a decision

## The problem

`prefs.sound` has carried `{ enabled, tone: "chime" | "soft" | "bell", volume }` since Day 03,
validated, with `label.playSample` — "Play sample sound" — in the message bank since Day 04.
The repository contains **no audio files at all**. Three tones are promised to the user and
none of them exists.

So Day 17 has to answer a question nobody has formally answered: where does the sound come
from?

## The decision

**Synthesise each tone in the offscreen document with the Web Audio API.** Three short
oscillator-and-envelope recipes, written in code. No `.mp3`, `.ogg` or `.wav` in the bundle.

**This is a ratification, and saying so matters.** The Day 2 spike's M7 already produced
audible beeps with "rising pitch" and "fade" through an `AudioContext`, which is synthesis —
nobody shipped an asset to get those. The choice was made implicitly two months ago and has
been load-bearing ever since, in SD-11 and in `prefs.sound.tone`'s three values. What did not
exist was a decision record, so a later day could have "added the sound files" without
anybody noticing a contradiction. This ADR closes that, rather than claiming a new idea.

## Why not ship assets

In the order the reasons actually weigh here:

1. **Nothing to license.** Three sound files means sourcing three sound files. D-003 forbids
   new paid services without the owner's explicit approval, and a free-to-use clip still
   carries a provenance question that somebody has to answer years from now. A synthesised
   tone has no provenance question at all.
2. **Nothing enters the bundle that the gates would have to be taught to ignore.** The build
   verifier rejects remote-URL literals and the secret scan reads every text file — 388 of
   them on the Day 16 run. A binary asset is a new category for both, and "the scanner skips
   this directory" is the kind of exception that is added once and then relied on.
3. **Exact control over the thing that was actually measured.** M7's two runs differ only in
   envelope and pitch, and the difference is 1-of-3 heard against 6-of-6. SD-11 is stated in
   those terms — "≥ 0.5 s with a short fade-in/out, distinct pitches". Those are parameters of
   a synthesiser. With three files they become properties of three recordings that nobody can
   adjust without re-recording, and `volume` becomes the only knob left.
4. **ADR-0005's no-network boundary stays trivially true.** No fetch, no asset URL, no
   `web_accessible_resources` entry, nothing for a CSP to permit.

## What this costs, stated plainly

A synthesised tone cannot be as rich as a designed one. Three oscillator recipes will sound
like three oscillator recipes. For a product whose sound is a half-second cue that must not
startle somebody who is already overstimulated, that is an acceptable trade and arguably the
right one — but it is a trade, and if the owner ever wants a designed sound, this ADR is what
they are overturning, not a technical obstacle.

The sample button is the mitigation: the user hears each tone, on their own gesture, before
any of them is ever used to interrupt them.

> **Corrected during the independent review (D-131).** This sentence was false when written.
> The sample button plays `prefs.sound.tone`, and nothing in the UI could change it, so the
> button could only ever play `chime` — the user could hear **one** tone, not each. The tone
> selector ships the same day, which is what makes the sentence true; it had been written as
> though a preference existing in storage were the same thing as a control existing on a page.
> That is the gap this whole day turned out to be about.

## What this does not decide

Whether anyone can **hear** it. FEASIBILITY M7 is explicit — **"`ok: true` from the audio API
does not prove the user heard it"** — and M3/M6 found notifications created without error that
never appeared on screen. The owner checks in AUDIO_SPEC §6 are where that is settled, and
SD-11 assigns this day the specific job of re-testing M7 run 1's unexplained first-beep miss.

Day 16 is the argument for taking that seriously: it shipped an overlay that mounted
correctly, reported success, and lived eight milliseconds.
