/**
 * The shell half of the Strict overlay (OVERLAY_SPEC v1.0, API_CONTRACTS §4, FR-I6).
 *
 * It owns the two-call injection, the single-use nonce, and the removal of an overlay the
 * session no longer wants. It owns no policy: whether a level-3 intervention happens at all
 * is `decideAlert`'s, and this module's `channelAvailable` is the fact that decision needs.
 *
 * Everything here goes through `inject.ts`, which is the only caller of `executeScript` and
 * carries the three guards (hardening resolved, target class, host permission). Nothing in
 * this file records a host, a URL or a title — the refusal reasons are codes.
 */
import { format } from "../../core/messages";
import type { ErrorCode } from "../../core/session";
import { trySnapshot } from "../../core/storage/snapshot";
import type { Preferences } from "../../core/types";
import { recordDismissal } from "../engine/dismissal";
import type { Engine } from "../engine/engine";
import type { KvArea } from "../storage/kv";
import type { InjectError, InjectTarget, Injector } from "./inject";

/** `storage.session` key (API_CONTRACTS §4.3; trusted contexts only, never storage.local). */
export const OVERLAY_PENDING_KEY = "overlay.pending";

/** API_CONTRACTS §4.3: how long a nonce stays usable. */
export const OVERLAY_TTL_MS = 120_000;

/** API_CONTRACTS §4.7: the durations the overlay's own chips offer. */
export const OVERLAY_BREAK_MINUTES: readonly number[] = [5, 10, 15];
export const OVERLAY_MUTE_MINUTES: readonly number[] = [15, 60, -1];

/** The "rest of this session" mute (BR-7), which has no minute count to render. */
const MUTE_REST_OF_SESSION = -1;

export type OverlayPending = {
  interventionId: string;
  nonce: string;
  tabId: number;
  documentId: string;
  expiresAt: number;
  /**
   * The match pattern call 1 was allowed against, so `remove()` can re-run the same guard
   * instead of guessing. It is a host the product already keeps for the session (segments
   * carry hosts, DATA_MODEL §2) and it lives in `storage.session`, which content scripts
   * cannot read and which does not survive the browser session.
   */
  origin: string;
};

/**
 * Why no overlay was shown. Each maps to the notice the panel already renders (AC-24):
 * a refused overlay is a *told* refusal, and per OVERLAY_SPEC §2 the telling is the
 * ordinary clamp path with a notice, not a special case in the shell.
 */
export type OverlayRefusal = "permission_missing" | "unavailable_page" | "not_hardened" | "failed" | "dismissed";

export type ShowResult = { ok: true; nonce: string } | { ok: false; refusal: OverlayRefusal };

export type OverlayLabels = ReturnType<typeof overlayLabels>;

/**
 * Every string the overlay renders, resolved here from the message bank (FR-I8,
 * ADR-0007). The overlay itself holds no copy: bundling the bank into a content script
 * would put all of it inside a page the product does not control, and the generic title is
 * the default precisely because anything rendered into the page's DOM is readable by the
 * site, closed shadow root or not (OVERLAY_SPEC §1.3).
 */
export function overlayLabels(prefs: Preferences, taskLabel: string) {
  const showTask = prefs.overlay.showTaskLabel && taskLabel !== "";
  return {
    title: showTask ? format("overlay.title", { task: taskLabel }) : format("overlay.title.generic"),
    body: format("overlay.body"),
    countdown: format("overlay.countdown"),
    countdownDone: format("overlay.countdownDone"),
    back: format("action.back"),
    continueAnyway: format("action.continueAnyway"),
    takeBreak: format("action.break"),
    mute: format("action.mute"),
    stop: format("action.stop"),
    breakChooser: format("overlay.breakChooser"),
    muteChooser: format("overlay.muteChooser"),
    breakOptions: OVERLAY_BREAK_MINUTES.map((minutes) => ({
      minutes,
      label: format("label.minutes", { minutes }),
    })),
    muteOptions: OVERLAY_MUTE_MINUTES.map((minutes) => ({
      minutes,
      label: minutes === MUTE_REST_OF_SESSION ? format("label.restOfSession") : format("label.minutes", { minutes }),
    })),
    stopConfirm: format("stop.confirm"),
    stopConfirmAction: format("action.stop"),
    keepGoing: format("stop.keepGoing"),
    cancel: format("label.cancel"),
  };
}

export type ShowRequest = {
  interventionId: string;
  target: InjectTarget;
  countdownSec: number;
  labels: OverlayLabels;
};

export type OverlayDeps = {
  injector: Injector;
  /** `chrome.storage.session` (API_CONTRACTS §4.3). Never `storage.local`. */
  session: KvArea;
  now: () => number;
  /** `crypto.randomUUID` in the worker, a counter in tests. */
  newNonce: () => string;
  diag?: (code: string) => void;
};

export type OverlayAdapter = {
  show(request: ShowRequest): Promise<ShowResult>;
  /** The stored pending record, or null when there is none or it cannot be read. */
  pending(): Promise<OverlayPending | null>;
  /**
   * Validates and **consumes** a nonce (single use, API_CONTRACTS §4.7). Returns the
   * pending record when the nonce matches, has not expired, and the sender's tab and
   * document are the ones it was bound to; null in every other case.
   */
  takeResponse(nonce: string, sender: { tabId?: number; documentId?: string }): Promise<OverlayPending | null>;
  /**
   * Removes the overlay from the page it is on and forgets the nonce (`RemoveOverlay`:
   * the session ended, the tab navigated, or all data was deleted).
   */
  remove(): Promise<OverlayPending | null>;
};

/** Which notice a refused injection earns. */
function refusalFor(error: InjectError): OverlayRefusal {
  switch (error) {
    case "permission_missing":
      return "permission_missing";
    case "forbidden_target":
      return "unavailable_page";
    case "not_hardened":
      return "not_hardened";
    case "not_mounted":
      // T9: the document went away between the two calls, so the intervention is
      // `dismissed` rather than a channel that was unavailable.
      return "dismissed";
    default:
      return "failed";
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A stored record of the wrong shape is no record: it is never half-trusted. */
export function parsePending(value: unknown): OverlayPending | null {
  if (!isRecord(value)) return null;
  const { interventionId, nonce, tabId, documentId, expiresAt } = value;
  if (typeof interventionId !== "string" || interventionId === "") return null;
  if (typeof nonce !== "string" || nonce === "") return null;
  if (typeof documentId !== "string" || documentId === "") return null;
  if (typeof tabId !== "number" || !Number.isInteger(tabId)) return null;
  if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) return null;
  if (typeof value.origin !== "string" || value.origin === "") return null;
  return { interventionId, nonce, tabId, documentId, expiresAt, origin: value.origin };
}

export function createOverlayAdapter(deps: OverlayDeps): OverlayAdapter {
  const diag = deps.diag ?? ((): void => undefined);

  const read = async (): Promise<OverlayPending | null> => {
    try {
      return parsePending(await deps.session.get(OVERLAY_PENDING_KEY));
    } catch {
      return null;
    }
  };

  const forget = async (): Promise<void> => {
    try {
      await deps.session.remove(OVERLAY_PENDING_KEY);
    } catch {
      diag("E_OVERLAY_PENDING_WRITE");
    }
  };

  /**
   * A removal has no tab metadata to hand — the session ended, it did not navigate — so the
   * target is rebuilt from the pending record, origin included, and `configure` re-runs the
   * same three guards. A permission revoked in the meantime means there is nothing left to
   * close, which is the right answer rather than an error.
   */
  const targetOf = (pending: OverlayPending): InjectTarget => ({
    tabId: pending.tabId,
    origin: pending.origin,
    incognito: false,
    excluded: false,
    internal: false,
  });

  /** Asks the overlay in `tabId` to close itself. Best effort by definition: the tab may
   * already have gone, which is the outcome that was wanted anyway. */
  const close = async (pending: OverlayPending): Promise<void> => {
    await deps.injector.configure(targetOf(pending), pending.documentId, null).catch(() => undefined);
  };

  return {
    async show(request) {
      // Call 1. The file, into the top frame, after the three guards.
      const first = await deps.injector.inject(request.target, ["overlay.js"]);
      if (!first.ok) return { ok: false, refusal: refusalFor(first.error) };
      const documentId = first.documentId;
      if (documentId === undefined) {
        // No documentId means call 2 cannot be bound to a document, and an unbound call 2
        // is exactly what T9 forbids. Refuse rather than inject into "whatever is there".
        diag("E_OVERLAY_NO_DOCUMENT");
        return { ok: false, refusal: "dismissed" };
      }

      // The nonce is stored **before** call 2, so a response can never arrive against a
      // record that does not exist yet (API_CONTRACTS §4.3).
      const nonce = deps.newNonce();
      const pending: OverlayPending = {
        interventionId: request.interventionId,
        nonce,
        tabId: request.target.tabId,
        documentId,
        expiresAt: deps.now() + OVERLAY_TTL_MS,
        origin: request.target.origin,
      };
      try {
        await deps.session.set(OVERLAY_PENDING_KEY, pending);
      } catch {
        // Without the record the overlay's answer could not be validated, and an overlay
        // nobody can answer is the overlay-you-cannot-escape case (T13).
        diag("E_OVERLAY_PENDING_WRITE");
        return { ok: false, refusal: "failed" };
      }

      // Call 2. Same document, or nothing.
      const second = await deps.injector.configure(request.target, documentId, {
        nonce,
        interventionId: request.interventionId,
        countdownSec: request.countdownSec,
        labels: request.labels,
      });
      if (!second.ok) {
        await forget();
        return { ok: false, refusal: refusalFor(second.error) };
      }
      return { ok: true, nonce };
    },

    pending: read,

    /**
     * **Validate first; consume only on a match (H1).**
     *
     * Single use still holds, and holds the way it was meant to: a response that passes
     * every check consumes the record **before** anything that could fail, so a replay of
     * the same nonce finds nothing. What changed is the refused case. Forgetting the record
     * unconditionally meant a *refused* response destroyed a **live** record, and that is
     * reachable: Chrome may fire an alarm late, so between `expiresAt` and a late
     * `ttlElapsed` the overlay is still on the page with live buttons. The user presses
     * "Back to task", this refuses it, and the old code also ate the record — so the TTL
     * then found nothing, recorded no dismissal, and the intervention settled with neither
     * a response nor a dismissal. That is the T13 instance D-092 was approved to close,
     * reopened inside the alarm-delay window.
     *
     * **The expired case, decided deliberately.** An expired record is left standing. The
     * TTL is then able to settle it as `dismissed` — the honest outcome for someone who
     * walked away — whereas forgetting it loses that outcome entirely, which is the harm
     * above. The record is in `storage.session`, is already past its own `expiresAt`, and
     * is of no use to an attacker: every later `takeResponse` refuses it on the same check.
     *
     * The other three refusals (wrong nonce, wrong tab, wrong document) leave it standing
     * for the same reason, and a stronger one: none of them is the user whose overlay this
     * is, so none of them may settle it.
     */
    async takeResponse(nonce, sender) {
      const pending = await read();
      if (pending === null) return null;
      if (pending.nonce !== nonce) return null;
      if (pending.expiresAt <= deps.now()) return null;
      if (sender.tabId !== pending.tabId || sender.documentId !== pending.documentId) return null;
      // Every check passed, so this is the one response this nonce gets. Consumed here,
      // ahead of the caller's own work, so a failure after this point cannot be replayed.
      await forget();
      return pending;
    },

    async remove() {
      const pending = await read();
      if (pending === null) return null;
      await forget();
      await close(pending);
      return pending;
    },
  };
}

/**
 * Whether `overlay` belongs in this intervention's deliverable channel set (ADR-0009,
 * OVERLAY_SPEC §2). All four facts are asked **per intervention**, never cached: the user
 * can revoke the host permission in Chrome's own UI at any moment, and a revoked permission
 * is an absent channel rather than an error.
 *
 * `hardened` is passed rather than awaited here so the caller can decide in one tick; a
 * pending `readyHardened` is not yet a yes.
 */
export function overlayChannelAvailable(input: {
  enabled: boolean;
  hostPermission: boolean;
  hardened: boolean;
  target: Pick<InjectTarget, "incognito" | "excluded" | "internal" | "origin">;
}): boolean {
  const { target } = input;
  if (!input.enabled || !input.hostPermission || !input.hardened) return false;
  if (target.incognito || target.excluded || target.internal) return false;
  return target.origin !== "";
}

// ---------------------------------------------------------------------------
// The response (API_CONTRACTS §4.7)
// ---------------------------------------------------------------------------

/**
 * §4.7's response set, exactly as API_CONTRACTS item 7 lists it.
 *
 * **Why `relevant` is in it**, with no button in the content script and no `label.*` key:
 * it is kept, and the comment that pointed at nothing is what was wrong. The list is a
 * *filter over an untrusted payload*, not a list of buttons, and the value is in the
 * contract. `relevant` goes to `respond()` like any other response, which answers
 * `not_implemented` — "this is relevant" needs `session.addRelevant`, which is v1.1
 * (messaging/respond.ts, API_CONTRACTS §4.7). Dropping the entry would make the same
 * message `invalid_argument` instead: "that is not one of our responses", about a value
 * that is one of ours and is merely not built yet. One is a true answer about a feature
 * that is coming; the other is a lie about the contract. The button arrives with
 * `session.addRelevant`, and nothing here has to change when it does.
 */
const OVERLAY_RESPONSES: readonly OverlayResponseName[] = [
  "back",
  "continue",
  "relevant",
  "break",
  "mute",
  "stop",
  "dismissed",
];

export type OverlayResponseName = "back" | "continue" | "relevant" | "break" | "mute" | "stop" | "dismissed";

export type OverlayResponseDeps = {
  /**
   * The shared `intervention.respond` implementation (src/shell/messaging/respond.ts). A
   * response given on the overlay means exactly what the same response means in the panel
   * or on a notification button — one implementation, so it cannot mean two things.
   */
  respond(payload: unknown): Promise<{ ok: true } | { ok: false; error: ErrorCode }>;
  /** The engine, or null when storage could not be opened. */
  engine(): Promise<Engine | null>;
  now(): number;
};

export type OverlayResponseHandler = {
  handle(pending: OverlayPending, payload: unknown): Promise<{ ok: true } | { ok: false; error: ErrorCode }>;
  /** Records a `dismissed` outcome with no response of the user's to act on (§4.8). */
  dismiss(interventionId: string): Promise<void>;
};

export function createOverlayResponseHandler(deps: OverlayResponseDeps): OverlayResponseHandler {
  /**
   * `dismissed` is an outcome, not a request: there is nothing to do, only something to
   * record. The write itself, and its rule — **the first answer is the answer** (D-079) —
   * is `recordDismissal`, which the navigation race (H2) reaches from inside the engine.
   * One implementation, so a dismissal cannot come to mean two things and the guard that
   * protects a real answer cannot drift between copies.
   *
   * Queued through `engine.run`, so it runs behind whatever input is in flight — including
   * the `confirm` that writes the record this is about.
   */
  async function dismiss(interventionId: string): Promise<void> {
    const engine = await deps.engine();
    if (engine === null) return;
    await engine.run((repos) => recordDismissal(repos, interventionId, deps.now())).catch(() => undefined);
  }

  return {
    dismiss,
    async handle(pending, payload) {
      const snap = trySnapshot(payload);
      if (!snap.ok || !isRecord(snap.value)) return { ok: false, error: "invalid_message" };
      const body = snap.value;
      const response = OVERLAY_RESPONSES.find((r) => r === body.response);
      if (response === undefined) return { ok: false, error: "invalid_argument" };
      if (response === "dismissed") {
        await dismiss(pending.interventionId);
        return { ok: true };
      }
      // Everything else is the ordinary command the panel would have sent. The durations
      // are re-checked there against the ranges their own commands use, so the overlay's
      // chips are not a way round `break.start`'s or `mute.set`'s limits.
      return deps.respond({
        interventionId: pending.interventionId,
        response,
        ...(body.breakMinutes !== undefined && { breakMinutes: body.breakMinutes }),
        ...(body.muteMinutes !== undefined && { muteMinutes: body.muteMinutes }),
      });
    },
  };
}
