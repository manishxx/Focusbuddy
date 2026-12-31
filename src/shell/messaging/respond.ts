/**
 * `intervention.respond` (API_CONTRACTS §3, FR-I5, FR-R2).
 *
 * It lives in its own module because it has two callers: the router, for the panel and
 * the intervention page, and the notification's own buttons, which arrive on a Chrome
 * listener and never go through a message envelope. One implementation, so a response
 * means the same thing wherever it was given.
 *
 * A response is a shortcut to something the user could do in the panel, never a second
 * way to change state: every action below goes through the ordinary command the panel
 * would have sent. What this module adds is the record — which intervention was
 * answered, how, and when (DATA_MODEL §2) — and FR-R2's focus of the last relevant tab.
 */
import { trySnapshot } from "../../core/storage/snapshot";
import { Checker } from "../../core/storage/validate";
import type { ErrorCode, SessionCommandType } from "../../core/session";
import type { InterventionRecord, InterventionResponse } from "../../core/types";
import type { Engine } from "../engine/engine";

/**
 * `{interventionId, response, muteMinutes?, breakMinutes?}` and nothing else. The
 * payload is untrusted whatever its declared type says, so the two optional durations
 * are checked against the ranges their own commands use — a response is not a way round
 * `mute.set`'s or `break.start`'s limits.
 */
export type RespondPayload = {
  interventionId: string;
  response: InterventionResponse;
  muteMinutes?: number;
  breakMinutes?: number;
};

/** The responses a user can send. `dismissed` and `ignored` are recorded, never sent. */
export const RESPONSES: readonly InterventionResponse[] = ["back", "relevant", "break", "mute", "stop", "continue"];

/** API_CONTRACTS: the break a check-in offers by default, and the default mute (BR-7). */
export const RESPOND_BREAK_MIN = 5;
export const RESPOND_MUTE_MIN = 15;

export function parseRespondPayload(
  payload: unknown,
): { ok: true; value: RespondPayload } | { ok: false; error: ErrorCode } {
  const snap = trySnapshot(payload);
  if (!snap.ok) return { ok: false, error: "invalid_message" };
  const c = new Checker();
  const o = c.obj(snap.value, "payload", ["interventionId", "response"], ["muteMinutes", "breakMinutes"]);
  if (c.errors.length > 0) return { ok: false, error: "invalid_message" };
  const interventionId = c.id(o.interventionId, "payload.interventionId");
  const response = c.oneOf(o.response, "payload.response", ["back", "relevant", "break", "mute", "stop", "continue"]);
  const muteMinutes =
    o.muteMinutes === undefined ? undefined : c.oneOf(o.muteMinutes, "payload.muteMinutes", [15, 60, -1]);
  const breakMinutes = o.breakMinutes === undefined ? undefined : c.int(o.breakMinutes, "payload.breakMinutes", 1, 60);
  if (c.errors.length > 0) return { ok: false, error: "invalid_argument" };
  return {
    ok: true,
    value: {
      interventionId,
      response,
      ...(muteMinutes !== undefined && { muteMinutes }),
      ...(breakMinutes !== undefined && { breakMinutes }),
    },
  };
}

export type ResponderDeps = {
  /** The engine, or null when storage could not be opened (the reply is storage_error). */
  engine: () => Promise<Engine | null>;
  /**
   * FR-R2: brings the last RELEVANT tab to the front for "Back to task". Absent (tests,
   * or a build with no tabs adapter) means the response is still recorded and nothing is
   * focused — a response is never refused because a tab could not be raised.
   */
  focusTab?: (tabId: number) => Promise<boolean>;
  /**
   * D-104: "this intervention has now been answered", for whatever else in the shell is
   * still showing the question. Today that is the Strict overlay, which is taken down by
   * `overlayLifecycle.answered` and only when it is up for this very intervention.
   *
   * It hangs here, at the one implementation every surface's response goes through — the
   * panel, the intervention page, the notification's own buttons and the overlay itself —
   * because the thing being closed is "the question is still on screen somewhere", which is
   * true of a response from *any* of them. A hook per surface would be four chances to
   * forget one. Absent (tests, or a build with no overlay) means nothing is notified.
   *
   * It is called after the response has been acted on and recorded, never instead of
   * either, and a failure in it cannot fail the response: what the user asked for has
   * already happened. Nothing here records anything — the answer is already on the record.
   */
  onAnswered?: (interventionId: string) => Promise<void>;
  now: () => number;
};

export type RespondResult = { ok: true } | { ok: false; error: ErrorCode };

export type Responder = { respond(payload: unknown): Promise<RespondResult> };

export function createResponder(deps: ResponderDeps): Responder {
  /** The command a response stands for, or `null` when it only needs recording. */
  async function act(
    engine: Engine,
    payload: RespondPayload,
    lastRelevantTab: number | undefined,
  ): Promise<RespondResult | null> {
    const send = async (type: SessionCommandType, body: unknown): Promise<RespondResult> => {
      const r = await engine.enqueue({ kind: "command", command: { type, payload: body } });
      return r.ok ? { ok: true } : { ok: false, error: r.error };
    };
    switch (payload.response) {
      case "break":
        return send("break.start", { minutes: payload.breakMinutes ?? RESPOND_BREAK_MIN });
      case "mute":
        return send("mute.set", { minutes: payload.muteMinutes ?? RESPOND_MUTE_MIN });
      case "stop":
        return send("session.stop", {});
      case "back":
        // FR-R2: the tab the product itself recorded as the last RELEVANT one. A tab
        // that has gone away is not an error, and nothing else is focused in its place.
        if (deps.focusTab !== undefined && lastRelevantTab !== undefined) {
          await deps.focusTab(lastRelevantTab).catch(() => false);
        }
        return null;
      default:
        // `continue` dismisses this episode and needs no command: the cooldown already
        // runs from the last delivery, so nothing further is owed (UX_GUIDELINES F4).
        return null;
    }
  }

  /**
   * The response on its own record (DATA_MODEL §2). A write that fails is not a failed
   * response: what the user asked for has already happened.
   *
   * **The first answer is the answer (D-079).** A record that already carries one is left
   * exactly as it is. `InterventionRecord` has room for one `response` and one
   * `respondedAt`, so a second write does not add an answer — it destroys the first one,
   * and the first is the one the user actually gave. Three ordinary ways to get here: a
   * notification button pressed twice, a notification answered after the panel already
   * answered the same check-in, and the reverse. The action still runs, because a user
   * who presses "Back to task" twice means it twice; only the record is protected, and
   * nothing is reported as an error, because nothing the user asked for failed.
   */
  async function record(engine: Engine, existing: InterventionRecord, response: InterventionResponse): Promise<void> {
    if (existing.response !== undefined) return;
    const at = deps.now();
    await engine
      .run((repos) =>
        repos.interventions === null
          ? Promise.resolve({ ok: true as const })
          : repos.interventions.put({ ...existing, response, respondedAt: at }),
      )
      .catch(() => undefined);
  }

  return {
    async respond(raw) {
      const parsed = parseRespondPayload(raw);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      const engine = await deps.engine();
      if (engine === null) return { ok: false, error: "storage_error" };
      // The id is resolved against the interventions this session actually has, so an
      // unknown or stale one is `not_found` rather than a response recorded against
      // nothing — which is what API_CONTRACTS asks for, and what stops a page from
      // answering a check-in that belongs to a session that has ended.
      const found = await engine.run(async (repos) => {
        const read = await repos.active.get();
        if (!("state" in read)) return null;
        const id = read.state.session.id;
        const records = repos.interventions === null ? [] : await repos.interventions.listForSession(id);
        const match = records.find((r) => r.id === parsed.value.interventionId);
        return match === undefined ? null : { record: match, lastRelevantTab: read.state.lastRelevant?.tabId };
      });
      if (found === null) return { ok: false, error: "not_found" };
      // v1.1: "This is relevant" is `session.addRelevant`, which this build does not
      // have. Recording the response and doing nothing about it would be worse than
      // saying so plainly.
      if (parsed.value.response === "relevant") return { ok: false, error: "not_implemented" };
      const acted = await act(engine, parsed.value, found.lastRelevantTab);
      if (acted !== null && !acted.ok) return acted;
      await record(engine, found.record, parsed.value.response);
      // D-104: and whatever is still asking the question comes down. After the record, so
      // the overlay never outlives its own answer by less than the write; swallowed,
      // because a response that happened is not failed by a removal that did not.
      if (deps.onAnswered !== undefined) await deps.onAnswered(parsed.value.interventionId).catch(() => undefined);
      return { ok: true };
    },
  };
}
