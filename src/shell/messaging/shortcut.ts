/**
 * The `mute-and-pause` keyboard command (manifest `commands`, UX_GUIDELINES §2.1,
 * FR-I11 / BR-7).
 *
 * `Alt+Shift+M` mutes for `prefs.shortcutMuteMin` and pauses, in one reducer pass, and
 * shows one confirmation notification. It is deliberately a thin reader of preferences
 * over the ordinary `mute.set` command: there is no second code path that can mute.
 *
 * **It must work with no session, without throwing.** A keyboard shortcut is global:
 * Chrome delivers it whether or not a session exists, whether or not storage opened, and
 * while the worker is still waking. With no session there is nothing to mute, so the
 * reducer replies `invalid_state`, no notification is shown, and the handler resolves
 * quietly. Nothing here rejects: an unhandled rejection in a top-level listener is
 * recorded as a bug by `sw.ts`, and a shortcut that does nothing is not a bug.
 *
 * `chrome.commands` has no programmatic trigger, so CDP cannot drive this (ALERT_SPEC
 * §6): the handler is unit-tested through its ports and the shortcut itself is an
 * owner check.
 */
import type { EngineReply } from "../engine/engine";
import { text } from "../engine/format";
import type { NotificationsPort } from "../engine/ports";

/** The manifest's command name (src/manifest.json `commands`). */
export const MUTE_AND_PAUSE = "mute-and-pause";

/** One id, so pressing the shortcut twice replaces the confirmation rather than stacking. */
export const SHORTCUT_NOTIFICATION_ID = "fb.mute.shortcut";

export type ShortcutDeps = {
  /** `prefs.shortcutMuteMin` (15 | 60 | -1). A failed read uses the stored default, 60. */
  readMuteMinutes: () => Promise<number>;
  send: (payload: { minutes: number; alsoPause: boolean }) => Promise<EngineReply>;
  notifications: Pick<NotificationsPort, "create">;
};

const DEFAULT_SHORTCUT_MUTE_MIN = 60;

const ALLOWED: readonly number[] = [15, 60, -1];

/**
 * Runs the command. Resolves with the reply so a test can assert the no-session case;
 * never rejects.
 */
export async function runMuteAndPause(deps: ShortcutDeps): Promise<EngineReply> {
  const read = await deps.readMuteMinutes().catch(() => DEFAULT_SHORTCUT_MUTE_MIN);
  // A stored value outside the three the preference allows is not a licence to mute for
  // an arbitrary time: fall back to the default rather than pass it on.
  const minutes = ALLOWED.includes(read) ? read : DEFAULT_SHORTCUT_MUTE_MIN;
  const reply = await deps
    .send({ minutes, alsoPause: true })
    .catch((): EngineReply => ({ ok: false, error: "internal" }));
  if (!reply.ok) return reply;
  // UX_GUIDELINES §2.1: one confirmation, and the "rest of session" wording when that is
  // what was asked for. A notification that cannot be shown changes nothing: the badge
  // already reads `II` and the panel already says muted.
  const rest = minutes < 0;
  await deps.notifications
    .create(SHORTCUT_NOTIFICATION_ID, {
      title: text("nudge.title", {}),
      // `mute.shortcut` is "Muted and paused for {minutes} min.", so the value is the
      // number of minutes and not a formatted duration — "1 h min." is what passing one
      // produces, and the bank's own wording is the test for it.
      message: rest ? text("mute.shortcut.rest", {}) : text("mute.shortcut", { minutes }),
    })
    .catch(() => undefined);
  return reply;
}
