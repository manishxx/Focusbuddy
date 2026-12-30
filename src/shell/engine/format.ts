/**
 * Turns reducer placeholder values into message-bank strings. Clock times use the
 * device's local time zone (the core stays pure); durations round up to
 * minutes, by the one rule in `src/core/session/time.ts`.
 */
import { formatDuration, type FxVars } from "../../core/session";
import { format, type MessageKey, type MessageVars } from "../../core/messages";

// The duration rule itself lives in src/core/session/time.ts, so the service worker and
// the side panel cannot drift apart. Re-exported here because this is where the shell's
// callers already look for it.
export { formatDuration };

const clockFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

export function formatClock(at: number): string {
  return clockFormat.format(at);
}

export function resolveVars(vars: FxVars): MessageVars {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(vars)) {
    out[k] = typeof v === "object" ? (v.kind === "clock" ? formatClock(v.at) : formatDuration(v.ms)) : v;
  }
  return out;
}

/** `variant` picks one of a rotated key's strings (`nudge.l1` has three). */
export function text(key: MessageKey, vars: FxVars, variant = 0): string {
  return format(key, resolveVars(vars), variant);
}
