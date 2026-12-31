/**
 * Message router (API_CONTRACTS §1–§3). Every runtime message goes through:
 *   1. sender validation (§2): `sender.id === runtime.id` and `sender.url`, without
 *      query or hash, exactly `getURL(p)` for p ∈ {sidepanel, options, intervention}.
 *      Anything else → forbidden_sender. The **overlay** sender class (Day 16) is the one
 *      exception: `sender.tab` present, `frameId === 0`, and a `documentId` that equals the
 *      stored `overlay.pending.documentId`. It may send `overlay.response` and nothing else,
 *      and an extension page may send everything **except** `overlay.response`.
 *   2. envelope validation (§1): exactly {v: 1, id, type, payload} (+ optional nonce),
 *      read from a plain-data snapshot; anything else → invalid_message.
 *   3. dispatch: session.* / break.* go to the engine; prefs.get and diag.get are
 *      queued reads; parse.intent runs the pure parser and stores nothing;
 *      data.deleteAll runs the delete-all flow (DATA_MODEL §6). Other contract types
 *      → not_implemented; unknown → unknown_type.
 * Replies carry error codes only, never free text.
 */
import { DEFAULT_PLANNED_MIN, parseIntent, SITES, TEXT_MAX } from "../../core/parser";
import { createResponder, type Responder } from "./respond";
import { SESSION_COMMAND_TYPES, type ErrorCode, type SessionCommandType } from "../../core/session";
import { DEFAULT_PREFERENCES } from "../../core/storage/defaults";
import { trySnapshot } from "../../core/storage/snapshot";
import { isPlainObject } from "../../core/storage/validate";
import type { Mode } from "../../core/types";
import type { Engine } from "../engine/engine";
import type { OverlayPending } from "../adapters/overlay";

export const EXTENSION_PAGES = ["sidepanel.html", "options.html", "intervention.html"] as const;

/** Every command type in API_CONTRACTS §3 and §4. */
export const CONTRACT_TYPES: readonly string[] = [
  "parse.intent",
  "session.start",
  "session.pause",
  "session.resume",
  "session.continue",
  "session.extend",
  "session.stop",
  "session.updateNote",
  "relevant.preview",
  "session.addRelevant",
  "overrides.list",
  "overrides.remove",
  "break.start",
  "break.end",
  "break.extend",
  "recovery.focusLastTab",
  "notify.test",
  "audio.sample",
  "intervention.respond",
  "mute.set",
  "prefs.get",
  "prefs.update",
  "permissions.changed",
  "history.list",
  "summary.get",
  "summary.setObjectiveDone",
  "recorded.view",
  "data.deleteSession",
  "data.deleteAll",
  "diag.get",
  "overlay.response",
];

/** The parts of chrome.runtime.MessageSender the router reads. */
export type SenderInfo = { id?: string; url?: string; tab?: unknown; frameId?: number; documentId?: string };

export type Reply =
  { id: string; ok: true; data?: unknown } | { id: string; ok: false; error: ErrorCode; data?: unknown };

export type RouterDeps = {
  runtimeId: string;
  /** chrome.runtime.getURL */
  getURL: (path: string) => string;
  /** Resolves once storage is open and the Startup input is queued; rejects if it can't open. */
  engine: () => Promise<Engine>;
  /**
   * Epoch ms for `parse.intent` (the parser is pure, so the shell reads the clock).
   * Defaults to Date.now().
   */
  now?: () => number;
  /**
   * Minutes to add to UTC for local time, for clock targets ("until 5pm").
   * Defaults to `-new Date().getTimezoneOffset()`; core never reads a time zone.
   */
  tzOffsetMin?: () => number;
  /**
   * `data.deleteAll` (DATA_MODEL §6, AC-12). Absent → the command replies
   * `not_implemented`, as it did before Day 09.
   */
  deleteAll?: (options: {
    resetPreferences: boolean;
  }) => Promise<{ failed: readonly string[]; canRevokeHost: boolean }>;
  /**
   * FR-R2: brings the last RELEVANT tab to the front for "Back to task". Absent (tests,
   * or a build with no tabs adapter) means the response is still recorded and nothing is
   * focused — a response is never refused because a tab could not be raised.
   */
  focusTab?: (tabId: number) => Promise<boolean>;
  /**
   * D-112: "this intervention has now been answered", forwarded to this module's own
   * responder.
   *
   * It has to be here as well as on `sw.ts`'s responder because **there are two of them**:
   * `createResponder` is one implementation and is *instantiated twice* — once in `sw.ts`
   * for the notification buttons, once here for the panel and the intervention page. D-104
   * put the hook on one instance and a comment claimed it covered all four surfaces, which
   * was false of the two this router serves: the surface ADR-0011 names first was the one
   * surface it did not reach. Absent means nothing is notified, as before.
   */
  onAnswered?: (interventionId: string) => Promise<void>;
  /**
   * The overlay side of §4.7. Absent (every build before Day 16, and any test that does not
   * care) means `overlay.response` is refused as `forbidden_sender`, which is what it was
   * before an overlay existed.
   */
  overlay?: {
    /** Validates and consumes the nonce against `overlay.pending`; null = no match. */
    takeResponse(nonce: string, sender: { tabId?: number; documentId?: string }): Promise<OverlayPending | null>;
    /** Acts on and records the response the overlay sent. */
    respond(pending: OverlayPending, payload: unknown): Promise<{ ok: true } | { ok: false; error: ErrorCode }>;
  };
};

/** API_CONTRACTS §3: `data.deleteAll` takes exactly `{resetPreferences: boolean}`. */
export function parseDeleteAllPayload(payload: unknown): { ok: true; resetPreferences: boolean } | { ok: false } {
  const snap = trySnapshot(payload);
  if (!snap.ok || !isPlainObject(snap.value)) return { ok: false };
  const keys = Object.keys(snap.value);
  if (keys.length !== 1 || keys[0] !== "resetPreferences" || typeof snap.value.resetPreferences !== "boolean") {
    return { ok: false };
  }
  return { ok: true, resetPreferences: snap.value.resetPreferences };
}

/** How long parse.intent waits for preferences before using the defaults (review F14). */
export const PREFS_WAIT_MS = 300;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const TYPE = /^[a-z][A-Za-z]{0,30}\.[a-z][A-Za-z]{0,30}$/;
const ENVELOPE_REQUIRED = ["v", "id", "type", "payload"];
const ENVELOPE_KEYS = [...ENVELOPE_REQUIRED, "nonce"];

const isSessionCommand = (t: string): t is SessionCommandType => SESSION_COMMAND_TYPES.some((c) => c === t);

/**
 * §2: the `overlay` sender class, as far as the sender object can tell. The `documentId`
 * is compared against the stored `overlay.pending` by the adapter, which also consumes the
 * nonce — one place owns "is this the overlay we injected", because two would drift.
 */
export function isOverlaySender(sender: SenderInfo, runtimeId: string): boolean {
  if (typeof sender.id !== "string" || sender.id !== runtimeId) return false;
  if (sender.tab === undefined || sender.tab === null) return false;
  if (sender.frameId !== 0) return false;
  return typeof sender.documentId === "string" && sender.documentId !== "";
}

/** The tab id on a sender, when it has one. Read without a cast: it is untrusted data. */
export function senderTabId(sender: SenderInfo): number | undefined {
  const tab: unknown = sender.tab;
  if (!isPlainObject(tab)) return undefined;
  return typeof tab.id === "number" ? tab.id : undefined;
}

/** §2: an extension page of this extension, by exact URL. */
export function isExtensionPageSender(sender: SenderInfo, runtimeId: string, getURL: (p: string) => string): boolean {
  if (typeof sender.id !== "string" || sender.id !== runtimeId) return false;
  if (typeof sender.url !== "string") return false;
  const bare = sender.url.split(/[?#]/, 1)[0] ?? "";
  return EXTENSION_PAGES.some((p) => bare === getURL(p));
}

type Envelope = { id: string; type: string; payload: unknown; nonce?: string };

function parseEnvelope(message: unknown): { ok: true; value: Envelope } | { ok: false; id: string } {
  const snap = trySnapshot(message);
  if (!snap.ok || !isPlainObject(snap.value)) return { ok: false, id: "" };
  const m = snap.value;
  const id = typeof m.id === "string" && ID.test(m.id) ? m.id : "";
  const keys = Object.keys(m);
  if (keys.some((k) => !ENVELOPE_KEYS.includes(k))) return { ok: false, id };
  if (ENVELOPE_REQUIRED.some((k) => !Object.hasOwn(m, k) || m[k] === undefined)) return { ok: false, id };
  if (m.v !== 1 || id === "" || typeof m.type !== "string" || !TYPE.test(m.type)) return { ok: false, id };
  if (m.nonce !== undefined && (typeof m.nonce !== "string" || m.nonce.length > 128)) return { ok: false, id };
  return {
    ok: true,
    value: { id, type: m.type, payload: m.payload, ...(m.nonce !== undefined && { nonce: m.nonce }) },
  };
}

const isEmptyObject = (v: unknown): boolean => isPlainObject(v) && Object.keys(v).length === 0;

/** API_CONTRACTS §3: `parse.intent` takes exactly `{text: string ≤ 1000}`. */
export function parseIntentText(payload: unknown): { ok: true; text: string } | { ok: false; error: ErrorCode } {
  const snap = trySnapshot(payload);
  if (!snap.ok || !isPlainObject(snap.value)) return { ok: false, error: "invalid_message" };
  const keys = Object.keys(snap.value);
  if (keys.length !== 1 || keys[0] !== "text" || typeof snap.value.text !== "string") {
    return { ok: false, error: "invalid_message" };
  }
  if (snap.value.text.length > TEXT_MAX) return { ok: false, error: "invalid_argument" };
  return { ok: true, text: snap.value.text };
}

export function createRouter(deps: RouterDeps): { handle(message: unknown, sender: SenderInfo): Promise<Reply> } {
  const err = (id: string, error: ErrorCode, data?: unknown): Reply => ({
    id,
    ok: false,
    error,
    ...(data !== undefined && { data }),
  });

  /** null when storage couldn't be opened (D-023: the reply is storage_error). */
  const engineOrNull = (): Promise<Engine | null> => deps.engine().catch(() => null);

  /**
   * `intervention.respond`, the **same implementation** as the notification buttons use
   * (src/shell/messaging/respond.ts) but a **separate instance**. Every dependency that
   * carries behaviour has to be passed to both; D-112 is what it costs to forget one.
   */
  const responder: Responder = createResponder({
    engine: engineOrNull,
    ...(deps.focusTab !== undefined && { focusTab: deps.focusTab }),
    ...(deps.onAnswered !== undefined && { onAnswered: deps.onAnswered }),
    now: deps.now ?? (() => Date.now()),
  });

  /**
   * The preferred mode for parse.intent, or null to use the built-in default. Racing a
   * timer keeps a pure command from waiting on storage (review F14).
   */
  async function defaultModeSource(): Promise<Mode | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), PREFS_WAIT_MS);
    });
    try {
      const engine = await Promise.race([engineOrNull(), expired]);
      if (engine === null) return null;
      const read = await Promise.race([
        engine
          .run((repos) => repos.prefs.get())
          .then((r) => r.prefs.defaultMode)
          .catch(() => null),
        expired,
      ]);
      return read;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /**
   * `recovery.focusLastTab` (FR-R2, API_CONTRACTS v1.1): brings the last RELEVANT tab to
   * the front, or `not_found` when there is none, it has gone away, or there is nothing
   * to focus it with.
   *
   * It names no intervention on purpose. "Back to task" is navigation, and the panel can
   * need it when it has no check-in id to name — after a worker restart the `pending` was
   * dropped uncounted (D-069), so there is no intervention to record a response against
   * and recording one anyway would be a false record. The user still gets the action.
   */
  async function focusLastTab(): Promise<boolean> {
    if (deps.focusTab === undefined) return false;
    const engine = await engineOrNull();
    if (engine === null) return false;
    const tabId = await engine.run(async (repos) => {
      const read = await repos.active.get();
      return "state" in read ? read.state.lastRelevant?.tabId : undefined;
    });
    if (tabId === undefined) return false;
    return deps.focusTab(tabId).catch(() => false);
  }

  async function dispatch(env: Envelope): Promise<Reply> {
    const { id, type, payload } = env;
    if (isSessionCommand(type)) {
      const engine = await engineOrNull();
      if (engine === null) return err(id, "storage_error");
      const r = await engine.enqueue({ kind: "command", command: { type, payload } });
      if (r.ok) return { id, ok: true, ...(r.data !== undefined && { data: r.data }) };
      return err(id, r.error, r.data);
    }
    if (type === "parse.intent") {
      const text = parseIntentText(payload);
      if (!text.ok) return err(id, text.error);
      // The parser itself touches no storage, so this command reads nothing and writes
      // nothing. Preferences supply one value, the default mode: if storage is in safe
      // mode, cannot open, or does not answer within PREFS_WAIT_MS, the built-in
      // defaults are used and the reply is still a draft (review F14).
      const prefs = await defaultModeSource();
      const result = parseIntent(text.text, {
        now: (deps.now ?? (() => Date.now()))(),
        tzOffsetMin: (deps.tzOffsetMin ?? (() => -new Date().getTimezoneOffset()))(),
        defaults: {
          plannedMin: DEFAULT_PLANNED_MIN,
          mode: prefs ?? DEFAULT_PREFERENCES.defaultMode,
        },
        sites: SITES,
      });
      return { id, ok: true, data: { draft: result.draft, warnings: result.warnings } };
    }
    if (type === "prefs.get" || type === "diag.get") {
      if (!isEmptyObject(payload)) return err(id, "invalid_message");
      const engine = await engineOrNull();
      if (engine === null) return err(id, "storage_error");
      if (type === "prefs.get") {
        const { prefs } = await engine.run((repos) => repos.prefs.get());
        return { id, ok: true, data: { prefs } };
      }
      const entries = await engine.run((repos) => repos.diag.list());
      return { id, ok: true, data: { entries } };
    }
    if (type === "prefs.update") {
      // FR-H1: a validated merge of top-level fields, replying with the effective prefs
      // (API_CONTRACTS §3). Day 16 needs it because the options page is the only place
      // `prefs.overlay` can be set — `permissions.request` needs the page's gesture.
      const snap = trySnapshot(payload);
      if (!snap.ok || !isPlainObject(snap.value)) return err(id, "invalid_message");
      const body = snap.value;
      const keys = Object.keys(body);
      if (keys.length !== 1 || keys[0] !== "patch") return err(id, "invalid_message");
      const engine = await engineOrNull();
      if (engine === null) return err(id, "storage_error");
      // Serialised like every other job, and through the engine's own repositories, so a
      // prefs write still invalidates the observe-context cache (m7).
      const out = await engine.run((repos) => repos.prefs.update(body.patch));
      // A patch the validator refuses is a value out of range, not a malformed message:
      // the field is there, the value is not one of ours (D-026).
      if (!out.ok) return err(id, "invalid_argument");
      return { id, ok: true, ...(out.prefs !== undefined && { data: { prefs: out.prefs } }) };
    }
    if (type === "data.deleteAll" && deps.deleteAll !== undefined) {
      const parsed = parseDeleteAllPayload(payload);
      if (!parsed.ok) return err(id, "invalid_message");
      const out = await deps.deleteAll({ resetPreferences: parsed.resetPreferences });
      // AC-12: the reply says what failed, so the page can tell the user plainly.
      return { id, ok: true, data: { failed: [...out.failed], canRevokeHost: out.canRevokeHost } };
    }
    if (type === "recovery.focusLastTab") {
      if (!isEmptyObject(payload)) return err(id, "invalid_message");
      return (await focusLastTab()) ? { id, ok: true } : err(id, "not_found");
    }
    if (type === "intervention.respond") {
      const out = await responder.respond(payload);
      return out.ok ? { id, ok: true } : err(id, out.error);
    }
    if (CONTRACT_TYPES.includes(type)) return err(id, "not_implemented");
    return err(id, "unknown_type");
  }

  /**
   * §4.7: the overlay's answer. The nonce is single-use and bound to `tabId` +
   * `documentId`, so a stale nonce, a response from the wrong document and a replay all
   * land in the same place — `forbidden_sender`, never a silent drop (OVERLAY_SPEC §8.3).
   *
   * The payload's `interventionId` has to be the one the nonce was minted for. Without
   * that check a valid nonce would be a licence to answer **any** intervention, which is a
   * larger hole than the one the nonce closes.
   */
  async function overlayResponse(env: Envelope, sender: SenderInfo): Promise<Reply> {
    const overlay = deps.overlay;
    if (overlay === undefined || env.nonce === undefined) return err(env.id, "forbidden_sender");
    const tabId = senderTabId(sender);
    const pending = await overlay.takeResponse(env.nonce, {
      ...(tabId !== undefined && { tabId }),
      ...(sender.documentId !== undefined && { documentId: sender.documentId }),
    });
    if (pending === null) return err(env.id, "forbidden_sender");
    const snap = trySnapshot(env.payload);
    if (!snap.ok || !isPlainObject(snap.value)) return err(env.id, "invalid_message");
    if (snap.value.interventionId !== pending.interventionId) return err(env.id, "forbidden_sender");
    const out = await overlay.respond(pending, snap.value);
    return out.ok ? { id: env.id, ok: true } : err(env.id, out.error);
  }

  return {
    async handle(message, sender) {
      const page = isExtensionPageSender(sender, deps.runtimeId, deps.getURL);
      const overlay = isOverlaySender(sender, deps.runtimeId);
      if (!page && !overlay) {
        const snap = trySnapshot(message);
        const raw = snap.ok && isPlainObject(snap.value) ? snap.value.id : undefined;
        return err(typeof raw === "string" && ID.test(raw) ? raw : "", "forbidden_sender");
      }
      const env = parseEnvelope(message);
      if (!env.ok) return err(env.id, "invalid_message");
      // §2: extension pages may send everything except overlay.response, and the overlay
      // may send overlay.response and nothing else.
      if (env.value.type === "overlay.response") {
        if (!overlay) return err(env.value.id, "forbidden_sender");
        try {
          return await overlayResponse(env.value, sender);
        } catch {
          return err(env.value.id, "internal");
        }
      }
      if (!page) return err(env.value.id, "forbidden_sender");
      try {
        return await dispatch(env.value);
      } catch {
        return err(env.value.id, "internal");
      }
    },
  };
}
