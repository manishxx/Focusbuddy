/**
 * The check-in delivery (ALERT_SPEC §3, §4.3; FR-I5, FR-I10, FR-I12).
 *
 * The core decides *that* a check-in is owed, writes `pending`, and emits `DeliverAlert`
 * with a bank key and its values. This module is the shell half: it turns that into one
 * notification with the two actions FR-I5 fixes, and reports the outcome back as the
 * `confirm` input §4.3 settles on.
 *
 * **The outcome is what Chrome actually did, not what we asked for.** Day 14's lesson is
 * exactly this one: thirteen days of green tests said the recovery notification worked,
 * and the first real run showed it had never fired. `chrome.notifications.create`
 * resolves with an id when the notification was created and rejects (or resolves with
 * nothing) when it was not — a denied permission, a suppressed channel (FR-I10). A
 * rejection is a `failed` outcome, which spends no cap and raises the
 * `notifications_unavailable` notice; it is never swallowed.
 *
 * `privateNotifications` arrives as `generic` on the effect and is already applied to
 * the keys by the core, exactly as it is for the start and recovery notifications: this
 * module never re-derives it and never adds a placeholder of its own.
 */
import { format, type MessageKey } from "../../core/messages";
import type { Effect } from "../../core/session";
import type { InterventionResponse } from "../../core/types";
import { text } from "./format";

export type DeliverAlertEffect = Extract<Effect, { type: "DeliverAlert" }>;

export type AlertContent = {
  title: string;
  message: string;
  /** FR-I5: Back to task · This is relevant, in that order. */
  buttons: string[];
  /** Level 2 and above stay on screen until answered; level 1 does not (UX_GUIDELINES F4). */
  requireInteraction: boolean;
};

/**
 * The notification's buttons, by index. A click gives Chrome's button index and nothing
 * else, so this order is the contract between the notification and the router.
 *
 * **One button, until `session.addRelevant` exists (D-078).** FR-I5 asks for two, and
 * "This is relevant" was shipped on Day 15 — then the first run of these buttons in a
 * real browser found that clicking it does nothing at all: `respond` answers
 * `not_implemented`, `sw.ts` discards that answer, and a notification button has nowhere
 * to show an error. A control that cannot act must not be offered. The panel keeps
 * showing the action greyed out, which is honest, because a greyed control explains
 * itself and a notification button does not. To restore it, add `"action.relevant"`
 * here and `"relevant"` below, in that order, and make `respond` record it.
 */
export const ALERT_BUTTON_KEYS: readonly MessageKey[] = ["action.back"];

/** The response each button stands for (API_CONTRACTS `intervention.respond`). */
export const ALERT_BUTTON_RESPONSES: readonly InterventionResponse[] = ["back"];

export function alertContent(fx: DeliverAlertEffect): AlertContent {
  return {
    title: text(fx.titleKey, {}),
    message: text(fx.bodyKey, fx.vars, fx.variant),
    buttons: ALERT_BUTTON_KEYS.map((k) => format(k)),
    requireInteraction: fx.level >= 2,
  };
}

/**
 * Which response a notification button click means, or `null` for an index this
 * notification does not have. Never guesses: an unknown index is not a response.
 */
export function responseForButton(index: number): InterventionResponse | null {
  return ALERT_BUTTON_RESPONSES[index] ?? null;
}
