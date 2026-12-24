// OBSERVATION_SPEC §2.2: the gate, and AC-20's "at most one storage read per wake".
import { describe, expect, it } from "vitest";
import { createGate, type GateFlags, MAX_READS_PER_WAKE } from "../../../src/shell/observation/gate";

function gateWith(answer: boolean | Error, log: string[] = []) {
  let resolveRead: ((value: boolean) => void) | null = null;
  const gate = createGate({
    readSession: () => {
      log.push("read");
      if (answer instanceof Error) return Promise.reject(answer);
      return new Promise<GateFlags>((resolve) => {
        resolveRead = (v) => resolve({ recording: v, present: v });
        resolve({ recording: answer, present: answer });
      });
    },
  });
  return { gate, log, release: () => resolveRead?.(true) };
}

describe("the gate", () => {
  it("starts unknown on a fresh SW evaluation", () => {
    expect(gateWith(false).gate.state()).toBe("unknown");
    expect(gateWith(false).gate.isOff()).toBe(false);
  });

  it("reads session.active exactly once, and concurrent events share the promise", async () => {
    const { gate, log } = gateWith(true);
    const results = await Promise.all([gate.isOn(), gate.isOn(), gate.isOn()]);
    expect(results).toEqual([true, true, true]);
    expect(log).toEqual(["read"]);
    expect(gate.reads()).toBe(1);
    expect(gate.state()).toBe("on");
    // Later calls never read again.
    expect(await gate.isOn()).toBe(true);
    expect(gate.reads()).toBe(1);
  });

  it("no session: one read, then off forever (AC-20)", async () => {
    const { gate } = gateWith(false);
    expect(await gate.isOn()).toBe(false);
    expect(gate.state()).toBe("off");
    expect(gate.isOff()).toBe(true);
    for (let i = 0; i < 10; i++) expect(await gate.isOn()).toBe(false);
    expect(gate.reads()).toBe(1);
  });

  it("the engine sets it directly, and that wins over an in-flight read", async () => {
    const { gate } = gateWith(true);
    const inFlight = gate.isOn();
    gate.set({ recording: false, present: false });
    expect(gate.state()).toBe("off");
    expect(await inFlight).toBe(false);
    expect(gate.state()).toBe("off");
    gate.set({ recording: true, present: true });
    expect(gate.state()).toBe("on");
  });

  it("a failed read leaves the gate unknown so the next event retries, and records nothing now", async () => {
    const { gate } = gateWith(new Error("storage"));
    expect(await gate.isOn()).toBe(false);
    expect(gate.state()).toBe("unknown");
    expect(await gate.isOn()).toBe(false);
    expect(gate.reads()).toBe(2);
    expect(gate.state()).toBe("unknown");
  });

  // m8: retrying for ever would turn a persistent storage failure into one storage read
  // per tab event — a flood of reads exactly when storage is already in trouble.
  it(`stops retrying after ${MAX_READS_PER_WAKE} failed reads and stays off until the engine sets it`, async () => {
    const { gate, log } = gateWith(new Error("storage"));
    for (let i = 0; i < 50; i++) expect(await gate.isOn()).toBe(false);
    expect(gate.reads()).toBe(MAX_READS_PER_WAKE);
    expect(log.length).toBe(MAX_READS_PER_WAKE);
    expect(gate.state()).toBe("off");
    expect(gate.isOff()).toBe(true);
    // The engine still gets the last word.
    gate.set({ recording: true, present: true });
    expect(gate.state()).toBe("on");
    expect(await gate.isOn()).toBe(true);
    expect(gate.reads()).toBe(MAX_READS_PER_WAKE);
  });
});

// D-036 M3: the gate answers two questions — "is this session recording?" (ACTIVE) and
// "is there a session at all?" (ACTIVE, PAUSED or ON_BREAK) — from one storage read.
describe("the gate's two questions", () => {
  function split(flags: { recording: boolean; present: boolean }, log: string[] = []) {
    const gate = createGate({
      readSession: () => {
        log.push("read");
        return Promise.resolve(flags);
      },
    });
    return { gate, log };
  }

  it("a paused session is present but not recording, from a single read", async () => {
    const { gate, log } = split({ recording: false, present: true });
    expect(gate.state()).toBe("unknown");
    expect(gate.presentState()).toBe("unknown");
    expect(gate.isOff()).toBe(false);
    expect(gate.isPresentOff()).toBe(false);
    const [recording, present] = await Promise.all([gate.isOn(), gate.isPresent()]);
    expect(recording).toBe(false);
    expect(present).toBe(true);
    expect(log).toEqual(["read"]);
    expect(gate.reads()).toBe(1);
    expect(gate.isOff()).toBe(true);
    expect(gate.isPresentOff()).toBe(false);
  });

  it("no session at all answers both with off, and that is AC-20", async () => {
    const { gate, log } = split({ recording: false, present: false });
    expect(await gate.isPresent()).toBe(false);
    expect(await gate.isOn()).toBe(false);
    expect(gate.isOff()).toBe(true);
    expect(gate.isPresentOff()).toBe(true);
    expect(log).toEqual(["read"]);
  });

  it("set() keeps both in step and wins over a read in flight", async () => {
    let release: (flags: GateFlags) => void = () => undefined;
    const gate = createGate({
      readSession: () =>
        new Promise<GateFlags>((resolve) => {
          release = resolve;
        }),
    });
    const pending = gate.isPresent();
    gate.set({ recording: true, present: true });
    expect(gate.state()).toBe("on");
    expect(gate.presentState()).toBe("on");
    release({ recording: false, present: false });
    await pending;
    // The engine's answer stands: a stale read must not reopen or close either gate.
    expect(gate.state()).toBe("on");
    expect(gate.presentState()).toBe("on");
  });

  it("a failed read leaves both unknown until the retry budget is spent", async () => {
    const gate = createGate({ readSession: () => Promise.reject(new Error("io")) });
    for (let i = 0; i < MAX_READS_PER_WAKE - 1; i++) {
      expect(await gate.isPresent()).toBe(false);
      expect(gate.presentState()).toBe("unknown");
    }
    expect(await gate.isPresent()).toBe(false);
    expect(gate.presentState()).toBe("off");
    expect(gate.state()).toBe("off");
    expect(gate.reads()).toBe(MAX_READS_PER_WAKE);
  });
});
