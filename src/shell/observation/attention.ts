/**
 * The browser-focus debounce (ATTENTION_SPEC §3.1, ARCHITECTURE §13 V7).
 *
 * `WINDOW_ID_NONE` may fire briefly when the side panel, a notification or a dialog
 * takes focus; whether it really does is owner check M20, still unverified. Until
 * then:
 *
 *  - `focused → false` is held for **2,000 ms**. Focus regained inside that window
 *    cancels it entirely: no input, no segment, no `attentionSince` move.
 *  - `focused → true` is sent **immediately**, and cancels any pending unfocus, and is
 *    **always** sent (D-036 C1). This memory of what was last reported lives for one
 *    SW evaluation, so suppressing a "redundant" regain swallowed it for ever whenever
 *    the worker had been restarted while Chrome was unfocused: the stored state said
 *    `browserFocused: false`, the tracker's fresh `true` said there was nothing to
 *    report, and every later segment was stamped `BROWSER_UNFOCUSED`. The reducer
 *    already dedupes — `withSignals` returns the identical state object and the engine
 *    writes nothing — so the cost is one enqueue and the saving was a correctness trap.
 *    A repeated *unfocus* is still suppressed: it only ever starts a timer.
 *
 * This lives in the shell so the reducer stays a pure function of the events it is
 * given, and the timer is injectable so tests need no real waiting.
 *
 * The input is stamped at the **confirmed** moment, not at the moment focus was lost
 * (D-036 N3): `at` is read when the timer fires, so a `BROWSER_UNFOCUSED` segment
 * starts 2 s after the window went away. That is deliberate — those 2 s are the price
 * of not reporting an absence that never happened, and the alternative (back-dating to
 * the event) would write segments for flaps the debounce exists to swallow.
 *
 * It is deliberately **not** coupled to the resolver: losing focus must stop
 * resolution at once (OBSERVATION_SPEC §2.3 step 2) and report the absence only once
 * it is real.
 */
import type { SessionInput } from "../../core/session";
import type { Timer } from "./resolver";

export const UNFOCUS_DEBOUNCE_MS = 2_000;

/** The engine refused or failed a focus input. Codes only — never a host or a title. */
export const DIAG_FOCUS = "E_FOCUS_SUBMIT";

export type AttentionDeps = {
  /** Hands the input to the engine. `ok: false` is a failure. */
  submit: (input: SessionInput) => Promise<{ ok: boolean }>;
  now: () => number;
  /** Appends a diagnostic code; best effort. */
  diag?: (code: string) => void;
  /** Injectable timer so tests need no real waiting. */
  schedule?: (run: () => void, ms: number) => Timer;
  debounceMs?: number;
};

export interface AttentionTracker {
  /** One `windows.onFocusChanged` event, already mapped to a boolean. */
  focusChanged(focused: boolean): void;
  /** Session end or delete-all: drop any pending unfocus and forget the last value. */
  reset(): void;
  /** Awaits any in-flight submit (tests, and the SW's own sequencing). */
  settled(): Promise<void>;
  /** Observed state, for tests. */
  stats(): { reported: boolean; pending: boolean };
}

const defaultSchedule = (run: () => void, ms: number): Timer => {
  const id = setTimeout(run, ms);
  return { clear: () => clearTimeout(id) };
};

export function createAttention(deps: AttentionDeps): AttentionTracker {
  const schedule = deps.schedule ?? defaultSchedule;
  const debounceMs = deps.debounceMs ?? UNFOCUS_DEBOUNCE_MS;
  /**
   * The last value sent to the engine in **this** SW evaluation, used only to keep a
   * second unfocus from stacking a second timer (see the note above on why a regain is
   * not gated on it).
   */
  let reported = true;
  let timer: Timer | null = null;
  let inFlight: Promise<void> | null = null;

  function cancel(): void {
    if (timer !== null) {
      timer.clear();
      timer = null;
    }
  }

  function send(focused: boolean): void {
    reported = focused;
    const run = deps
      .submit({ kind: "focus", focused, at: deps.now() })
      .then(
        (reply) => {
          if (!reply.ok) deps.diag?.(DIAG_FOCUS);
        },
        () => deps.diag?.(DIAG_FOCUS),
      )
      .then(() => {
        if (inFlight === run) inFlight = null;
      });
    inFlight = run;
  }

  return {
    focusChanged(focused) {
      if (focused) {
        // A regain inside the window cancels the pending unfocus entirely, and is then
        // always reported: the reducer, which holds the persisted truth, dedupes it.
        const wasPending = timer !== null;
        cancel();
        if (!wasPending) send(true);
        else reported = true;
        return;
      }
      if (!reported || timer !== null) return;
      timer = schedule(() => {
        timer = null;
        send(false);
      }, debounceMs);
    },
    reset() {
      cancel();
      reported = true;
    },
    async settled() {
      for (let i = 0; i < 20; i++) {
        if (inFlight !== null) await inFlight;
        else return;
      }
    },
    stats: () => ({ reported, pending: timer !== null }),
  };
}
