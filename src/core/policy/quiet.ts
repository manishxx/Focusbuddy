/**
 * Quiet hours (ALERT_SPEC §5.2, BR-6): a window of the user's *device local* day in
 * which an intervention is delivered visually only.
 *
 * Quiet hours **downgrade, they never silence**. Nothing in this file can return a
 * `SilenceReason`; it only lowers the ceiling the decided level is clamped against.
 * Someone who set quiet hours asked for peace, not for the product to stop working at
 * night.
 *
 * Pure: no clock (the instant comes in as `now`), no chrome, no storage. `new Date(now)`
 * is used as a calendar, never as a clock — it is never constructed without an argument,
 * so the result depends only on `now` and the device's time zone, which is exactly the
 * "device local time" the preference is specified in (`Preferences.quietHours`).
 */
import type { Preferences } from "../types";

export const MINUTES_PER_DAY = 1440;

/** The `HH:MM` shape `validatePreferences` accepts (storage/validate.ts `isValidHhmm`). */
const HHMM = /^([01][0-9]|2[0-3]):([0-5][0-9])$/;

/**
 * Minutes since local midnight for an `HH:MM` string, or `undefined` when the string is
 * not one. The validator rejects anything else, so `undefined` means a record the
 * validator never saw — see `inQuietHours` for what is done about it.
 */
export function minuteOfDay(hhmm: string): number | undefined {
  const m = HHMM.exec(hhmm);
  if (m === null) return undefined;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h * 60 + min;
}

/** Minutes since local midnight at the instant `now`, on the device's own clock. */
export function localMinuteOfDay(now: number): number {
  const d = new Date(now);
  return d.getHours() * 60 + d.getMinutes();
}

/**
 * Is `now` inside the quiet window?
 *
 * - `null` quiet hours (the default) are never quiet.
 * - A window may cross midnight (`22:00`–`07:00`), which is the common case, so the
 *   comparison is "start ≤ m < end" only when start < end, and "m ≥ start or m < end"
 *   otherwise.
 * - `start === end` is rejected by the preferences validator (`quietHours.end`,
 *   `equals_start`). Reaching it here means an empty window, and an empty window is
 *   not quiet.
 * - An **unparseable** window is treated as quiet. The validator makes it unreachable,
 *   but of the two ways to be wrong about a stored value we take the quieter one: a
 *   malformed window that silenced the sound at noon is a nuisance, and one that let the
 *   sound through at 3 a.m. is the harm the preference exists to prevent (ALERT_SPEC §1.1,
 *   "every rule can only ever reduce interruption").
 */
export function inQuietHours(quietHours: Preferences["quietHours"], now: number): boolean {
  if (quietHours === null) return false;
  const start = minuteOfDay(quietHours.start);
  const end = minuteOfDay(quietHours.end);
  if (start === undefined || end === undefined) return true;
  if (start === end) return false;
  const m = localMinuteOfDay(now);
  return start < end ? m >= start && m < end : m >= start || m < end;
}
