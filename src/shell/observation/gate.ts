/**
 * The observation gate (OBSERVATION_SPEC §2.2, AC-20): "no work without a session".
 *
 * Three states:
 * - `"off"`   — every listener returns immediately: no `tabs.get`, no `windows.*`, no
 *               storage read, no allocation beyond the early return.
 * - `"on"`    — resolution may run.
 * - `"unknown"` — a fresh SW evaluation. Exactly **one** `session.active` existence
 *               read per wake decides it, and concurrent events share the single
 *               in-flight promise. The read goes through the engine's repository, so
 *               it shares the queue and the delete epoch (DATA_MODEL §8.1).
 *
 * The engine keeps the gate in step afterwards (`set`): `"on"` after a session.start,
 * `"off"` when the state becomes null or ENDING or the session is PAUSED/ON_BREAK.
 * A paused or on-break session records nothing (ARCHITECTURE §5.1.1), which is also
 * what keeps AC-20 true for the break case.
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

export type GateDeps = {
  /** One existence read of `session.active`; true only for an ACTIVE session. */
  hasActiveSession: () => Promise<boolean>;
};

export interface Gate {
  /** The current state, without touching storage. */
  state(): GateState;
  /** Fast path: true when the state is already `"off"`. */
  isOff(): boolean;
  /** Resolves the gate, reading storage at most once per SW evaluation. */
  isOn(): Promise<boolean>;
  /** The engine's hook: keeps the gate in step with the session state. */
  set(on: boolean): void;
  /** How many storage reads this gate has made (AC-20's test asserts 1). */
  reads(): number;
}

export function createGate(deps: GateDeps): Gate {
  let state: GateState = "unknown";
  let inFlight: Promise<boolean> | null = null;
  let reads = 0;

  return {
    state: () => state,
    isOff: () => state === "off",
    set(on) {
      state = on ? "on" : "off";
      // A later answer from an in-flight read must not override what the engine knows.
      inFlight = null;
    },
    isOn() {
      if (state !== "unknown") return Promise.resolve(state === "on");
      if (inFlight !== null) return inFlight;
      reads += 1;
      const p = deps.hasActiveSession().then(
        (on) => {
          // `set` may have run while the read was in flight; it wins.
          if (inFlight === p) {
            state = on ? "on" : "off";
            inFlight = null;
          }
          return state === "on";
        },
        () => {
          // A failed read leaves the gate unknown: the next event retries, up to
          // MAX_READS_PER_WAKE reads in all (m8), after which the gate is "off" until
          // the engine sets it. Returning false means this event records nothing,
          // which is the safe direction either way.
          if (inFlight === p) {
            inFlight = null;
            if (reads >= MAX_READS_PER_WAKE) state = "off";
          }
          return false;
        },
      );
      inFlight = p;
      return p;
    },
    reads: () => reads,
  };
}
