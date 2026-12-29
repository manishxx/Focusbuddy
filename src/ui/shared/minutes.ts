/**
 * Whole minutes, and the minute-boundary tick (PANEL_SPEC §2.3, UX_GUIDELINES U6).
 * No `setInterval`, no per-second render, no ticking seconds.
 */
import { useEffect, useState } from "react";
import { MINUTE_MS } from "../../core/session";

/**
 * Whole minutes between `now` and `endsAt`: **rounded up**, never negative, matching
 * `formatDuration` in `src/core/session/time.ts`. The panel renders the words with that
 * one function; this is for the thresholds it has to compare against — BR-2's "the break
 * would run past the session end".
 */
export function minutesLeft(endsAt: number, now: number): number {
  return Math.max(0, Math.ceil((endsAt - now) / MINUTE_MS));
}

/** The remaining milliseconds to hand to `formatDuration`: never negative. */
export function msLeft(endsAt: number, now: number): number {
  return Math.max(0, endsAt - now);
}

const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

/** A wall-clock time, in the device's own time zone (the core stays pure). */
export function formatClock(at: number): string {
  return clock.format(at);
}

/**
 * Milliseconds until the *displayed* value changes.
 *
 * The displayed value rounds up, so `ceil(r / 60 000)` is `k` for every `r` in
 * `((k−1)·60 000, k·60 000]`: it drops **at** the boundary, not after it, which is the
 * opposite of a floored display. The wake-up is therefore `r mod 60 000` exactly, and a
 * remainder of zero means the value has only just changed and the next change is a whole
 * minute away. The modulo is taken positively, so an `endsAt` that has already passed
 * schedules a wake-up instead of a negative delay.
 */
export function nextTickDelay(endsAt: number, now: number): number {
  return (((endsAt - now) % MINUTE_MS) + MINUTE_MS) % MINUTE_MS || MINUTE_MS;
}

/**
 * Re-renders at the next minute boundary of the displayed value and no more often.
 * Returns the moment of the latest render. `endsAt: undefined` schedules nothing.
 */
export function useMinuteTick(endsAt: number | undefined): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (endsAt === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    const schedule = (): void => {
      // Once the displayed value is at zero it cannot change again, so the panel stops waking
      // up (m11). What happens at the end of a session is the engine's to announce; the panel
      // holds "0m left" until the snapshot that says otherwise arrives.
      if (Date.now() >= endsAt) return;
      timer = setTimeout(
        () => {
          if (!live) return;
          setNow(Date.now());
          schedule();
        },
        nextTickDelay(endsAt, Date.now()),
      );
    };
    schedule();
    return () => {
      live = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [endsAt]);

  return now;
}
