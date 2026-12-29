/**
 * The one place the panel renders text the user (or a page) wrote.
 *
 * `format()` already strips bidirectional controls from, and truncates, every placeholder
 * it fills (UX_GUIDELINES §5 rule 10), but a label rendered on its own — the task on the
 * active view, an inline edit's current value, an allowed host in a chip — goes into the DOM
 * without passing through a message. Day 13 review m5: run those through the same two steps,
 * from one helper, so a 4 000-character task label cannot stretch the panel and a direction
 * mark cannot reorder the copy beside it.
 *
 * `name` is the placeholder name the same value carries inside a message, so a task reads
 * the same whether it is rendered alone or inside `continue.panel`. A name with no limit in
 * `PLACEHOLDER_LIMITS` (a host) is stripped but not cut, exactly as `format()` leaves it.
 */
import { PLACEHOLDER_LIMITS, stripBidiControls, truncate } from "../../core/messages";

export function userText(name: string, value: string): string {
  const safe = stripBidiControls(value);
  const limit = PLACEHOLDER_LIMITS[name];
  return limit === undefined ? safe : truncate(safe, limit);
}
