/**
 * The command client (API_CONTRACTS §1–§3, PANEL_SPEC §2.2). Writes go one way: a control
 * sends exactly one command and then waits for the next snapshot. Nothing here renders the
 * effect of a command, because the engine is the single writer.
 *
 * `PanelCommandType` names only the types the router dispatches today, so the panel cannot
 * name a command that does not exist.
 */
import type { ErrorCode, SessionCommandType } from "../../core/session";
import { isPlainObject } from "../../core/storage/validate";

/**
 * `mute.set` is listed by PANEL_SPEC §2.2 but is `not_implemented` in the router today, so
 * no control sends it; see the Day 13 report.
 */
export type PanelCommandType = SessionCommandType | "parse.intent" | "mute.set";

/** A reply with `ok: false`, carrying the contract's error code and nothing else. */
export class CommandError extends Error {
  readonly code: ErrorCode;
  readonly data: unknown;
  constructor(code: ErrorCode, data?: unknown) {
    super(code);
    this.name = "CommandError";
    this.code = code;
    this.data = data;
  }
}

const CODES: readonly ErrorCode[] = [
  "invalid_message",
  "unknown_type",
  "forbidden_sender",
  "invalid_state",
  "not_found",
  "permission_missing",
  "storage_error",
  "internal",
  "invalid_argument",
  "not_implemented",
];

/**
 * Builds exactly `{v: 1, id, type, payload}` with a fresh id, and resolves with the reply's
 * `data` when `ok`. Every other outcome — a refusal, a reply that is not a reply, or a
 * transport failure — rejects with a `CommandError`. Callers handle rejection; a command is
 * never retried automatically.
 */
export async function send(type: PanelCommandType, payload: unknown): Promise<unknown> {
  const envelope = { v: 1 as const, id: crypto.randomUUID(), type, payload };
  let reply: unknown;
  try {
    reply = await chrome.runtime.sendMessage(envelope);
  } catch {
    throw new CommandError("internal");
  }
  if (!isPlainObject(reply) || typeof reply.id !== "string" || typeof reply.ok !== "boolean") {
    throw new CommandError("internal");
  }
  if (!reply.ok) {
    const code = CODES.find((c) => c === reply.error);
    throw new CommandError(code ?? "internal", reply.data);
  }
  return reply.data;
}
