/**
 * The offscreen document's player (SD-11's shared `AudioContext`, AUDIO_SPEC §3).
 *
 * SD-11 names one shared context per offscreen document. M7 found that a fresh context per
 * beep also works, so the requirement is not about whether a sound comes out — it is about
 * not accumulating contexts, which is a property and therefore testable. `makeContext` is a
 * dependency so that it can be counted without a browser.
 *
 * These tests also drive the two pieces of state the document owns rather than core: the
 * pitch ladder's position and the earliest next start. `tones.test.ts` asserts the rules
 * over `planTone`; this file asserts the player actually carries them from one play to the
 * next, which is the part a pure function cannot.
 */
import { describe, expect, it } from "vitest";
import { createSoundPlayer, type AudioContextLike } from "../../../src/offscreen/player";
import type { TonePlan } from "../../../src/core/audio";
import { PLAY_SOUND } from "../../../src/offscreen/protocol";

type FakeContext = AudioContextLike & { currentTime: number; state: AudioContextState; resumes: number };

function fakeContext(state: AudioContextState = "running"): FakeContext {
  const ctx: FakeContext = {
    currentTime: 0,
    state,
    resumes: 0,
    resume: () => {
      ctx.resumes += 1;
      ctx.state = "running";
      return Promise.resolve();
    },
  };
  return ctx;
}

function rig(options: { contexts?: FakeContext[]; render?: (ctx: FakeContext, plan: TonePlan) => void } = {}) {
  const made: FakeContext[] = [];
  const plans: TonePlan[] = [];
  const queue = [...(options.contexts ?? [])];
  const player = createSoundPlayer<FakeContext>({
    makeContext: () => {
      const ctx = queue.shift() ?? fakeContext();
      made.push(ctx);
      return ctx;
    },
    render:
      options.render ??
      ((_ctx, plan) => {
        plans.push(plan);
      }),
  });
  return { player, made, plans };
}

const play = (tone: "chime" | "soft" | "bell" = "chime", volume = 1) => ({ kind: PLAY_SOUND, tone, volume }) as const;

describe("SD-11: one shared AudioContext per offscreen document", () => {
  it("builds one context for six plays", async () => {
    const r = rig();
    for (let i = 0; i < 6; i += 1) expect((await r.player.play(play())).ok).toBe(true);
    expect(r.made.length).toBe(1);
    expect(r.player.contextsCreated()).toBe(1);
  });

  it("replaces a context that has been closed rather than scheduling into it", async () => {
    const closed = fakeContext("running");
    const r = rig({ contexts: [closed, fakeContext()] });
    expect((await r.player.play(play())).ok).toBe(true);
    closed.state = "closed";
    expect((await r.player.play(play())).ok).toBe(true);
    expect(r.player.contextsCreated()).toBe(2);
  });

  it("resumes a suspended context once, and plays", async () => {
    const suspended = fakeContext("suspended");
    const r = rig({ contexts: [suspended] });
    expect((await r.player.play(play())).ok).toBe(true);
    expect(suspended.resumes).toBe(1);
  });
});

describe("the player carries SD-11's state from one play to the next", () => {
  it("pitches rise across plays, and the gap is held without a timer", async () => {
    const r = rig();
    for (let i = 0; i < 6; i += 1) await r.player.play(play("soft"));
    const pitches = r.plans.map((p) => p.pitchHz);
    for (let i = 1; i < pitches.length; i += 1) expect(pitches[i]).toBeGreaterThan(pitches[i - 1] ?? 0);
    const starts = r.plans.map((p) => p.startSec);
    // A literal 2, not the constant: see the note in `tones.test.ts`. An assertion built
    // from the value it is checking moves whenever that value does.
    for (let i = 1; i < starts.length; i += 1)
      expect((starts[i] ?? 0) - (starts[i - 1] ?? 0)).toBeGreaterThanOrEqual(2);
  });

  it("a context that has moved on by itself plays immediately: the gap never delays a real check-in", async () => {
    const ctx = fakeContext();
    const r = rig({ contexts: [ctx] });
    await r.player.play(play());
    ctx.currentTime = 360; // six minutes later, the next episode
    await r.player.play(play());
    expect(r.plans.at(-1)?.startSec).toBe(360);
  });

  it("reports the pitch and start it actually scheduled", async () => {
    const r = rig();
    const reply = await r.player.play(play("bell", 0.5));
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(reply.tone).toBe("bell");
    expect(reply.pitchHz).toBe(r.plans[0]?.pitchHz);
    expect(reply.startSec).toBe(r.plans[0]?.startSec);
    expect(reply.contextState).toBe("running");
  });
});

describe("what the player refuses to claim (D-088)", () => {
  it("`no_audio` when the context will not reach running", async () => {
    const stuck = fakeContext("suspended");
    stuck.resume = () => Promise.resolve(); // resolves, but the state never changes
    const r = rig({ contexts: [stuck] });
    expect(await r.player.play(play())).toEqual({ ok: false, reason: "no_audio" });
  });

  it("`no_audio` when a context cannot be constructed at all", async () => {
    const player = createSoundPlayer<FakeContext>({
      makeContext: () => {
        throw new Error("no audio hardware");
      },
      render: () => undefined,
    });
    expect(await player.play(play())).toEqual({ ok: false, reason: "no_audio" });
  });

  it("`failed` when scheduling throws, and neither counter moves", async () => {
    let throwNext = true;
    const plans: TonePlan[] = [];
    const player = createSoundPlayer<FakeContext>({
      makeContext: fakeContext,
      render: (_ctx, plan) => {
        if (throwNext) throw new Error("graph refused");
        plans.push(plan);
      },
    });
    expect(await player.play(play())).toEqual({ ok: false, reason: "failed" });
    throwNext = false;
    await player.play(play());
    // The failed play took no pitch and no slot: the next one is still the bottom of the
    // ladder and starts at once. A counter advanced by a tone nobody heard would put the
    // *second* check-in a step up the ladder for no reason.
    expect(plans[0]?.repeat).toBe(0);
    expect(plans[0]?.startSec).toBe(0);
  });
});
