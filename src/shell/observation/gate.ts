/**
 * The observation gate (OBSERVATION_SPEC §2.2, AC-20): "no work without a session".
 *
 * It answers **two** questions, which D-036 M3 separated because they are not the same
 * question and conflating them made the shell drop the focus signal:
 *
 *  - `recording` — the session is ACTIVE. Gates observation: a paused or on-break
 *    session records nothing (ARCHITECTURE §5.1.1).
 *  - `present` — there is a session at all (ACTIVE, PAUSED or ON_BREAK). Gates
 *    **attention**: the raw device signals stay current while paused, which is what
 *    the continue prompt and the auto-pause's absence clock are built on. Before the
 *    split, `windows.onFocusChanged` returned early whenever the session was paused,
 *    so the reducer's handling of a focus input in PAUSED was unreachable code.
 *
 * AC-20 is untouched: with **no** session both answers are "off" and no handler
 * touches another Chrome API.
 *
 * Three states, tracked per question:
 * - `"off"`   — every listener returns immediately: no `tabs.get`, no `windows.*`, no
 *               storage read, no allocation beyond the early return.
 * - `"on"`    — resolution may run.
 * - `"unknown"` — a fresh SW evaluation. Exactly **one** `session.active` existence
 *               read per wake decides it, and concurrent events share the single
 *               in-flight promise. The read goes through the engine's repository, so
 *               it shares the queue and the delete epoch (DATA_MODEL §8.1).
 *
 * The engine keeps the gate in step afterwards (`set`), from the state it has just
 * published: `recording` only for ACTIVE, `present` for ACTIVE, PAUSED and ON_BREAK.
 *
 * A failed read is retried by the next event, but at most `MAX_READS_PER_WAKE` times;
 * after that the gate stays `"off"` until the engine sets it (m8).
 */

export type GateState = "unknown" | "on" | "off";

/**
 * m8: a failed existence read leaves the gate `"unknown"` and the next event retries,
 * but at most this many reads per SW wake. Retrying for ever would turn a persistent
 * storage failure into one storage read per tab event; after the last failure the gate
 * is `"off"` until the engine sets it.
 */
export const MAX_READS_PER_WAKE = 3;

/** What one read of `session.active` establishes (M3). */
export type GateFlags = {
  /** The session is ACTIVE: observation may run. */
  recording: boolean;
  /** There is a session in ACTIVE, PAUSED or ON_BREAK: attention may be reported. */
  present: boolean;
};

export type GateDeps = {
  /** One read of `session.active`, answering both questions at once. */
  readSession: () => Promise<GateFlags>;
};

export interface Gate {
  /** The recording state, without touching storage. */
  state(): GateState;
  /** The session-present state, without touching storage. */
  presentState(): GateState;
  /** Fast path: true when recording is already known to be off. */
  isOff(): boolean;
  /** Fast path: true when "no session at all" is already known. */
  isPresentOff(): boolean;
  /** Resolves recording, reading storage at most once per SW evaluation. */
  isOn(): Promise<boolean>;
  /** Resolves session-present, sharing that same single read. */
  isPresent(): Promise<boolean>;
  /** The engine's hook: keeps the gate in step with the session state. */
  set(flags: GateFlags): void;
  /** How many storage reads this gate has made (AC-20's test asserts 1). */
  reads(): number;
}

export function createGate(deps: GateDeps): Gate {
  let recording: GateState = "unknown";
  let present: GateState = "unknown";
  let inFlight: Promise<GateFlags> | null = null;
  let reads = 0;

  /** One read answers both questions; concurrent callers share it. */
  function read(): Promise<GateFlags> {
    if (inFlight !== null) return inFlight;
    reads += 1;
    const p = deps.readSession().then(
      (flags) => {
        // `set` may have run while the read was in flight; it wins.
        if (inFlight === p) {
          recording = flags.recording ? "on" : "off";
          present = flags.present ? "on" : "off";
          inFlight = null;
        }
        return { recording: recording === "on", present: present === "on" };
      },
      () => {
        // A failed read leaves both unknown: the next event retries, up to
        // MAX_READS_PER_WAKE reads in all (m8), after which the gate is "off" until
        // the engine sets it. Returning false means this event records nothing,
        // which is the safe direction either way.
        if (inFlight === p) {
          inFlight = null;
          if (reads >= MAX_READS_PER_WAKE) {
            recording = "off";
            present = "off";
          }
        }
        return { recording: false, present: false };
      },
    );
    inFlight = p;
    return p;
  }

  return {
    state: () => recording,
    presentState: () => present,
    isOff: () => recording === "off",
    isPresentOff: () => present === "off",
    set(flags) {
      recording = flags.recording ? "on" : "off";
      present = flags.present ? "on" : "off";
      // A later answer from an in-flight read must not override what the engine knows.
      inFlight = null;
    },
    isOn() {
      if (recording !== "unknown") return Promise.resolve(recording === "on");
      return read().then((f) => f.recording);
    },
    isPresent() {
      if (present !== "unknown") return Promise.resolve(present === "on");
      return read().then((f) => f.present);
    },
    reads: () => reads,
  };
}
