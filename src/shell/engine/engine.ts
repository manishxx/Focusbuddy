/**
 * The engine (ARCHITECTURE §4): one input at a time through a promise queue.
 *
 *   load session.active → reduce → persist (put / remove) → run effects
 *
 * - Persist happens BEFORE effects. If it fails, no effect runs and a diag code is
 *   recorded (plus a storage_error notice for the next snapshot, ARCHITECTURE §10).
 * - E_STORAGE_DELETED means "Delete all data" won the race: the input is dropped
 *   quietly (DATA_MODEL §8.1).
 * - Effects run in order; each failure becomes a diag code and the rest still run.
 * - A corrupt session.active is ended (stale_pause, no summary) before any input
 *   is applied to it (DATA_MODEL §8).
 * - An ENDING session.active is finished (summary + purge + remove) before any input
 *   is applied (D-023, review F3), so a failed summary write never leaves the user stuck.
 * - Startup gets the notification state from the port (AC-32 start repeat, leftover
 *   fb.* notifications) and, when a session exists, re-reads both raw attention
 *   signals (ATTENTION_SPEC §2.1); `session.start` re-reads them too (D-035);
 *   `idle` events are back-dated by idleThresholdSec (D-023, F7).
 */
import type { Classification, Observation, ObserveContext } from "../../core/observation";
import { defaultPreferences } from "../../core/storage/defaults";
import {
  buildSnapshot,
  notificationIds,
  reduceSession,
  snapshotKey,
  type Effect,
  type ErrorCode,
  type Notice,
  type ReduceResult,
  type SessionInput,
} from "../../core/session";
import type { Clock } from "../../core/clock";
import { DELIVERABLE_LEVEL_TODAY, ladderCapped, type AlertDecision, type AlertContext } from "../../core/policy";
import type { ActiveState, InterventionLevel, InterventionRecord, Preferences } from "../../core/types";
import { errorCode } from "../storage/idb";
import type { DiagRepo, PrefsRepo } from "../storage/kvRepos";
import { STORAGE_DELETED } from "../storage/kvLock";
import type { StorageRepos } from "../storage/openStorage";
import { alertContent } from "./alerts";
import { createClassifier } from "./classifier";
import { text } from "./format";
import { showRecovery } from "./recovery";
import type { EffectPorts, SignalsPort } from "./ports";
import { buildSummaryAndPurgeRaw } from "./summary";

const SNAPSHOT_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Badge text colour (UX_GUIDELINES §2.1: white on every fill). */
export const BADGE_TEXT_COLOR = "#ffffff";

export type EngineRepos = Pick<StorageRepos, "active" | "prefs" | "diag" | "sessions" | "segments" | "interventions">;

export type EngineReply =
  | { ok: true; data?: Readonly<Record<string, unknown>> }
  | { ok: false; error: ErrorCode; data?: Readonly<Record<string, unknown>> };

export type EngineOptions = {
  repos: EngineRepos;
  ports: EffectPorts;
  clock: Clock;
  newId: () => string;
  /** Start-up notices (openStorage), shown in every snapshot of this wake. */
  notices?: readonly Notice[];
  /**
   * Storage opened in safe mode (DATA_MODEL §5): session.* / break.* reply storage_error
   * with no state change, and Startup ends any session (stale_pause, no summary).
   * prefs.get and diag.get (run()) keep working.
   */
  safeMode?: boolean;
  /** The reducer; tests inject one to drive effects the Day 07 reducer never emits. */
  reduce?: typeof reduceSession;
  /**
   * The relevance classifier handed to the reducer (ARCHITECTURE §5.3). Defaults to
   * `createClassifier()`, which memoises the `TopicContext` for this service-worker
   * evaluation (CLASSIFIER_SPEC §2). Tests inject one to pin a class.
   */
  classify?: (obs: Observation, state: ActiveState) => Classification;
  /** The cap storage was opened with; the reducer holds `segSeq` at `cap - 1` (D-032). */
  segmentCap?: number;
  /**
   * Called after every input with the resulting state, so the shell can keep the
   * observation gate in step with it (OBSERVATION_SPEC §2.2). Never throws out:
   * a failing hook must not fail the input.
   */
  onState?: (state: ActiveState | null) => void;
  /**
   * Re-reads `chrome.idle` and window focus for Startup (ATTENTION_SPEC §2.1).
   * Absent (tests, and any wake where it can't be read) = keep the stored signals.
   */
  signals?: SignalsPort;
  /**
   * The shell's cached `ObserveContext` (prefs + our own origin). The recovery title
   * gate runs the live url and title through the same `observe()` the live pipeline
   * uses, so it needs the same context (ADR-0008). Absent = no title is ever used.
   */
  observeContext?: () => Promise<ObserveContext>;
  /**
   * The intervention policy (ALERT_SPEC §2). **Required**, with no default: a build that
   * forgot to wire it would decide every check-in to be a silence and tell nobody, which
   * is the Day 14 defect in its exact shape. Preferences are read per input and handed
   * over here, so the policy itself stays pure.
   */
  decideAlert: (state: ActiveState, prefs: Preferences, now: number, ctx: AlertContext) => AlertDecision;
  /**
   * The highest rung of the ladder this build can actually deliver (ALERT_SPEC §3).
   * Defaults to `DELIVERABLE_LEVEL_TODAY` — level 1, a notification. Day 16 (overlay)
   * and Day 17 (sound) raise it here, and nowhere else.
   */
  maxAlertLevel?: InterventionLevel;
};

export interface Engine {
  /** Queues one input; resolves with the reply once it has been processed. */
  enqueue(input: SessionInput): Promise<EngineReply>;
  /**
   * The check-in this worker last attempted, for the notification buttons: a click
   * gives a notification id and a button index and nothing else, and the notification
   * id is per session (`fb.alert.<sessionId>`), so the intervention it belongs to is
   * read from here. `undefined` when this worker has delivered none.
   */
  currentCheckIn(): { interventionId: string; level: InterventionLevel } | undefined;
  /**
   * The check-in a clicked check-in notification stands for, read from **storage**
   * (D-079). `currentCheckIn()` above answers the same question from memory and is
   * therefore unanswerable after the worker that delivered it has died — which is the
   * whole defect: a notification still on the user's screen, with a button they are
   * pressing now, did nothing at all.
   *
   * `null` when this notification cannot be answered: no readable session, a
   * notification left over from a **different** session, or no check-in on record. The
   * caller clears the notification in that case, so a dead button stops being a button.
   *
   * Queued like every other read, so it runs behind the `confirm` the delivery queued
   * behind itself (§4.3) — by the time this looks, the `InterventionRecord` is written.
   */
  checkInForNotification(notificationId: string): Promise<{ interventionId: string; level: InterventionLevel } | null>;
  /** Queues a read-only job (prefs.get, diag.get) behind earlier inputs. */
  run<T>(job: (repos: EngineRepos) => Promise<T>): Promise<T>;
}

const isDeleted = (error: unknown): boolean => errorCode(error, "") === STORAGE_DELETED;

/**
 * The check-in a published snapshot was carrying, so a restarted worker can still name
 * the one the panel is showing. Validated like every other stored value: a wrong shape
 * is a bug, and a bug must not become a response that names the wrong intervention.
 */
function readCheckIn(raw: unknown): { interventionId: string; episodeId: string; level: InterventionLevel } | null {
  if (typeof raw !== "object" || raw === null || !("session" in raw)) return null;
  const session: unknown = raw.session;
  if (typeof session !== "object" || session === null) return null;
  if (!("checkIn" in session) || !("id" in session)) return null;
  const checkIn: unknown = session.checkIn;
  if (typeof checkIn !== "object" || checkIn === null) return null;
  if (!("interventionId" in checkIn) || !("level" in checkIn)) return null;
  const id: unknown = checkIn.interventionId;
  const level: unknown = checkIn.level;
  if (typeof id !== "string" || !SNAPSHOT_ID.test(id)) return null;
  if (level !== 1 && level !== 2 && level !== 3) return null;
  // The snapshot does not carry the episode id (it is not the panel's business), so the
  // episode is unknown until the next delivery. An unknown episode must not resurrect a
  // check-in from a drift that has since closed, so it is left as the empty string, which
  // matches no episode id: the panel's action set loses its id after a restart, and
  // never points at the wrong intervention. See the D15-B2 report.
  return { interventionId: id, episodeId: "", level };
}

/**
 * D-079: the check-in a clicked `fb.alert.<sessionId>` notification stands for.
 *
 * **Which record.** The **most recent** `InterventionRecord` of the active session, by
 * `createdAt`. That is not the same rule as "the most recent one with no response yet",
 * which is the obvious candidate and is wrong: a repeat *replaces* the notification
 * rather than stacking (one id per session — see `notificationIds`), so what is on
 * screen is always the session's latest check-in. If check-in 1 went unanswered and
 * check-in 2 replaced it and was answered in the panel, "latest unanswered" resolves to
 * **1** — and records the user's press against a check-in the notification they pressed
 * is not showing. Latest-by-`createdAt` always names the thing on screen, and refusing
 * to overwrite an answer is a separate rule that belongs on the write (see
 * `messaging/respond.ts`), not on the lookup.
 *
 * **Which session.** The notification id is rebuilt from the *active* session's own id
 * with the product's own builder and compared exactly. A notification left over from a
 * previous session names that session, so it can never match, and it is turned away
 * without a guess or a parse. No active session likewise matches nothing.
 *
 * Every read failure is `null`: a click that cannot be resolved must not throw inside a
 * Chrome listener, and the caller treats `null` as "this notification is dead".
 */
async function resolveCheckIn(
  notificationId: string,
  repos: EngineRepos,
): Promise<{ interventionId: string; level: InterventionLevel } | null> {
  let read;
  try {
    read = await repos.active.get();
  } catch {
    return null;
  }
  if (!("state" in read)) return null;
  const sessionId = read.state.session.id;
  if (notificationId !== notificationIds(sessionId).alert) return null;
  if (repos.interventions === null) return null;
  const records = await repos.interventions.listForSession(sessionId).catch((): InterventionRecord[] => []);
  let latest: InterventionRecord | undefined;
  // `>=`, so the later row wins a tie on `createdAt`: two check-ins cannot share an
  // instant in this build, but storage order is the better answer if they ever do.
  for (const r of records) if (latest === undefined || r.createdAt >= latest.createdAt) latest = r;
  return latest === undefined ? null : { interventionId: latest.id, level: latest.level };
}

async function readPrefs(prefs: PrefsRepo): Promise<Preferences> {
  try {
    return (await prefs.get()).prefs;
  } catch {
    return defaultPreferences();
  }
}

async function appendDiag(diag: DiagRepo, codes: readonly string[]): Promise<void> {
  try {
    await diag.appendMany(codes);
  } catch {
    // Diag is best effort.
  }
}

export function createEngine(options: EngineOptions): Engine {
  const { repos, ports, clock, newId } = options;
  const reduce = options.reduce ?? reduceSession;
  const classify =
    options.classify ??
    // D-041 m5: a classifier that threw must not read as "the page had not loaded yet".
    // Diag is best effort by design (a code and a time, never user data), so this is
    // deliberately not awaited: a classification is synchronous inside the reducer.
    createClassifier({
      onError: (code) => {
        void appendDiag(repos.diag, [code]);
      },
    });
  const notices: Notice[] = (options.notices ?? []).map((n) => ({ code: n.code, at: n.at }));
  const maxAlertLevel = options.maxAlertLevel ?? DELIVERABLE_LEVEL_TODAY;
  let lastSummaryId: string | undefined;
  /**
   * The check-in the shell last attempted, so the panel can answer one (snapshot
   * `session.checkIn`) and a notification click can name it. **Attempted**, not
   * delivered: a check-in whose notification Chrome refused is exactly the one the panel
   * has to be able to answer (FR-I10). It survives a worker restart the way
   * `lastSummaryId` does — through the published snapshot — and `buildSnapshot` scopes it
   * to its own drift episode, so it can never offer a response to a drift that is over.
   */
  let lastIntervention: { interventionId: string; episodeId: string; level: InterventionLevel } | undefined;
  let lastPublished: string | null = null;
  let seeded = false;
  let tail: Promise<unknown> = Promise.resolve();

  function serial<T>(job: () => Promise<T>): Promise<T> {
    const result = tail.then(job, job);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /**
   * Queues the outcome of a delivery as its own input (ALERT_SPEC §4.3). Deliberately
   * not awaited by its caller: see the `DeliverAlert` case.
   */
  function settle(input: SessionInput): Promise<unknown> {
    return serial(async () => {
      try {
        return await process(input);
      } catch {
        await appendDiag(repos.diag, ["E_CONFIRM_FAILED"]);
        return undefined;
      }
    });
  }

  function notifyState(state: ActiveState | null): void {
    if (options.onState === undefined) return;
    try {
      options.onState(state);
    } catch {
      // A shell hook must never fail an input.
    }
  }

  function addNotice(code: Notice["code"], at: number): void {
    if (!notices.some((n) => n.code === code)) notices.push({ code, at });
  }

  /** lastSummaryId survives SW restarts in storage.session (not browser restarts). */
  async function seedFromSnapshot(): Promise<void> {
    if (seeded) return;
    seeded = true;
    try {
      const raw = await ports.snapshot.read();
      if (typeof raw === "object" && raw !== null && "lastSummaryId" in raw) {
        const id: unknown = raw.lastSummaryId;
        if (typeof id === "string" && SNAPSHOT_ID.test(id)) lastSummaryId = id;
      }
      const seeded = readCheckIn(raw);
      if (seeded !== null) lastIntervention = seeded;
    } catch {
      // Nothing to seed.
    }
  }

  /**
   * ALERT_SPEC §4.4 / D-080: stamps `pending.attemptedAt` and persists it, immediately
   * before the delivery effect calls Chrome.
   *
   * **Why the shell writes this and not the reducer.** `pending` is already persisted
   * before any effect runs, so `createdAt` cannot tell "written" from "attempted" — the
   * two differ precisely by whether the effect runner got as far as
   * `notifications.create`, which only the effect runner knows. The reducer is pure and
   * the engine's rule is persist-then-effects, so the one place this fact exists is
   * here, inside the handler, before the call. The alternative considered was a separate
   * `StampAttempt` effect emitted ahead of `DeliverAlert`: it would still be the shell
   * writing the state, one effect later, and it adds an effect type, a diag code and a
   * fake to every test rig for nothing.
   *
   * Persist-before-effects is untouched: the reducer's own state went to storage before
   * this ran, and this adds one further durable write before the side effect, never
   * after it. The in-memory `state` is deliberately **not** mutated — it is the
   * reducer's output — and nothing needs it to be: `process` re-reads `session.active`
   * for every input, so the `confirm` queued behind this one reads the stamped record.
   *
   * A write that fails is a diag code and the delivery goes ahead anyway. The failure
   * mode it re-opens (a survivor counted as undelivered) is strictly less bad than the
   * one refusing to deliver would create (a drifting user never interrupted at all).
   */
  async function stampAttempt(state: ActiveState | null, interventionId: string, codes: string[]): Promise<void> {
    const pending = state?.pending;
    if (state === null || pending === undefined) return;
    if (pending.interventionId !== interventionId || pending.attemptedAt !== undefined) return;
    try {
      const written = await repos.active.put({ ...state, pending: { ...pending, attemptedAt: clock.now() } });
      if (!written.ok) codes.push("E_ATTEMPT_INVALID");
    } catch (error) {
      if (isDeleted(error)) throw error; // "Delete all data" won the race: drop the input
      codes.push(errorCode(error, "E_ATTEMPT_NOT_STAMPED"));
    }
  }

  async function runEffect(
    fx: Effect,
    state: ActiveState | null,
    codes: string[],
    privateNotifications: boolean,
  ): Promise<void> {
    switch (fx.type) {
      case "ScheduleAlarm":
        await ports.alarms.create(
          fx.name,
          fx.when !== undefined ? { when: fx.when } : { periodMin: fx.periodMin ?? 0.5 },
        );
        return;
      case "ClearAlarm":
        await ports.alarms.clear(fx.name);
        return;
      case "ShowNotification":
        await ports.notifications.create(fx.id, { title: text(fx.titleKey, {}), message: text(fx.bodyKey, fx.vars) });
        return;
      case "ClearNotification":
        await ports.notifications.clear(fx.id);
        return;
      case "SetBadge":
        await ports.action.setBadgeText(fx.text);
        if (fx.color !== undefined) await ports.action.setBadgeColors(fx.color, BADGE_TEXT_COLOR);
        return;
      case "SetActionTitle":
        await ports.action.setTitle(text(fx.key, fx.vars));
        return;
      case "PublishSnapshot": {
        const snap = buildSnapshot(state, notices, lastSummaryId, clock.now(), lastIntervention);
        const key = snapshotKey(snap);
        if (key === lastPublished) return; // published only when its content changes (§6)
        await ports.snapshot.publish(snap);
        lastPublished = key;
        return;
      }
      case "ShowRecovery": {
        // DRIFT_SPEC §4: the text is assembled here, from the note, the **live** tab
        // title and the objective, and the title is dropped the moment it is shown.
        // The classifier handed over is the engine's own, so the gate on that title is
        // the same observe-and-classify path every page takes (ADR-0008, C1).
        await showRecovery(state, fx, {
          ...(ports.tabs !== undefined && { tabs: ports.tabs }),
          ...(options.observeContext !== undefined && { observeContext: options.observeContext }),
          classify,
          show: (id, content) => ports.notifications.create(id, content),
          privateNotifications: privateNotifications,
        });
        return;
      }
      case "DeliverAlert": {
        lastIntervention = { interventionId: fx.interventionId, episodeId: fx.episodeId, level: fx.level };
        // ALERT_SPEC §4.4 / D-080: durable **before** Chrome is asked, so a worker that
        // dies in the window between the two leaves a survivor that says so.
        await stampAttempt(state, fx.interventionId, codes);
        let outcome: "shown" | "failed" = "shown";
        try {
          await ports.notifications.create(notificationIds(fx.sessionId).alert, alertContent(fx));
        } catch (error) {
          if (isDeleted(error)) throw error; // "Delete all data" won the race: drop the input
          // FR-I10: a notification Chrome would not show is not a delivery. The cap is
          // not spent, and the reducer raises the notice when it settles this outcome.
          outcome = "failed";
          codes.push("E_FX_ALERT_NOT_SHOWN");
        }
        // §4.3: the outcome comes back as its own input, so the counters move only after
        // a delivery that really happened. Queued and never awaited: effects run
        // **inside** the serial queue, and awaiting a job queued behind this one would
        // wedge the queue for the life of the worker (D-062).
        void settle({ kind: "confirm", interventionId: fx.interventionId, outcome });
        return;
      }
      case "RecordIntervention": {
        if (repos.interventions === null) return;
        const written = await repos.interventions.put(fx.record);
        if (!written.ok) codes.push("E_INTERVENTION_INVALID");
        return;
      }
      case "RaiseNotice":
        addNotice(fx.code, clock.now());
        return;
      case "BuildSummaryAndPurgeRaw": {
        const out = await buildSummaryAndPurgeRaw(state, fx, repos);
        codes.push(...out.codes);
        // D-082c: a summary built over a read that failed is incomplete, and a diag code
        // is not a user surface. The notice is, and `endingEffects` publishes the
        // snapshot after this effect, so it reaches the panel in the same pass.
        for (const code of out.notices) addNotice(code, clock.now());
        if (out.summaryId !== undefined) lastSummaryId = out.summaryId;
        return;
      }
      case "AppendSegment": {
        if (repos.segments === null) return;
        const r = await repos.segments.append(fx.segment);
        // After a crash, the segment may already be there (DATA_MODEL §8).
        if (!r.ok && !r.errors.includes("segment:duplicate_seq")) codes.push("E_SEGMENT_INVALID");
        return;
      }
      case "CloseSegment": {
        if (repos.segments === null) return;
        // D-031: the repository's close path. `append` never overwrites a row, so this
        // is the only way `end` reaches storage. D-032: the close names its `seq` and
        // the repository refuses any other row — a mismatch means effects were lost
        // between persist and run, which would otherwise credit one host's minutes to
        // another, so it earns its own code. An already-closed row is a crash replay:
        // success, no code.
        const outcome = await repos.segments.closeSegment(fx.sessionId, fx.seq, fx.end);
        if (outcome === "stale") codes.push("E_FX_SEGMENT_STALE");
        else if (outcome === "refused") codes.push("E_FX_SEGMENT");
        return;
      }
      case "Diag":
        codes.push(fx.code);
        return;
    }
  }

  const FX_CODES: Readonly<Record<Effect["type"], string>> = {
    ScheduleAlarm: "E_FX_ALARM_CREATE",
    ClearAlarm: "E_FX_ALARM_CLEAR",
    ShowNotification: "E_FX_NOTIFICATION_CREATE",
    ClearNotification: "E_FX_NOTIFICATION_CLEAR",
    SetBadge: "E_FX_BADGE",
    SetActionTitle: "E_FX_ACTION_TITLE",
    PublishSnapshot: "E_FX_SNAPSHOT",
    BuildSummaryAndPurgeRaw: "E_FX_SUMMARY",
    ShowRecovery: "E_FX_RECOVERY",
    DeliverAlert: "E_FX_ALERT",
    RecordIntervention: "E_FX_INTERVENTION",
    RaiseNotice: "E_FX_NOTICE",
    AppendSegment: "E_FX_SEGMENT",
    // A thrown close is a segment write that really failed (OBSERVATION_SPEC §7 lists
    // no separate code for it; `E_FX_SEGMENT_STALE` is for a refused, not a failed, close).
    CloseSegment: "E_FX_SEGMENT",
    Diag: "E_FX_DIAG",
  };

  async function runEffects(
    effects: readonly Effect[],
    state: ActiveState | null,
    privateNotifications = false,
  ): Promise<void> {
    const codes: string[] = [];
    for (const fx of effects) {
      try {
        await runEffect(fx, state, codes, privateNotifications);
      } catch (error) {
        if (!isDeleted(error)) codes.push(FX_CODES[fx.type]);
      }
    }
    if (codes.length > 0) await appendDiag(repos.diag, codes);
  }

  /** Persists `result.state`; returns an error reply if the write failed. */
  async function persist(
    before: ActiveState | null,
    hadRecord: boolean,
    result: ReduceResult,
    now: number,
  ): Promise<EngineReply | null> {
    const next = result.state;
    if (next === null ? !hadRecord : before !== null && JSON.stringify(before) === JSON.stringify(next)) return null;
    try {
      if (next === null) await repos.active.remove();
      else {
        const written = await repos.active.put(next);
        if (!written.ok) {
          await appendDiag(repos.diag, ["E_ACTIVE_INVALID_WRITE"]);
          return { ok: false, error: "internal" };
        }
      }
      return null;
    } catch (error) {
      if (isDeleted(error)) return { ok: false, error: "storage_error" };
      addNotice("storage_error", now);
      await appendDiag(repos.diag, [errorCode(error, "E_PERSIST_FAILED")]);
      return { ok: false, error: "storage_error" };
    }
  }

  /**
   * Startup re-reads the two raw attention signals (ATTENTION_SPEC §2.1). A failed
   * read is not a failed Startup: the stored signals stay.
   */
  async function withSignals(
    state: ActiveState | null,
    input: SessionInput,
    idleThresholdSec: number,
  ): Promise<SessionInput> {
    const port = options.signals;
    if (port === undefined) return input;
    // `session.start` too (D-035): chrome.idle.onStateChanged fires only on a
    // TRANSITION, so a session begun on an already-idle machine would report
    // ACTIVE_INPUT until the next transition or SW restart.
    const forStart = input.kind === "command" && input.command.type === "session.start" && state === null;
    const forStartup = input.kind === "startup" && input.corrupt !== true;
    // AC-20 ("no work without a session"): with no session, or one that is already
    // ending, Startup's reducer ignores the signals, so Chrome is not touched for them.
    if (forStartup && (state === null || state.session.state === "ENDING")) return input;
    if (!forStart && !forStartup) return input;
    const read: Awaited<ReturnType<SignalsPort["read"]>> = await port.read(idleThresholdSec).catch(() => ({}));
    const signals = {
      ...(read.idleState !== undefined && { idleState: read.idleState }),
      ...(read.browserFocused !== undefined && { browserFocused: read.browserFocused }),
    };
    if (input.kind === "command") return { ...input, signals };
    return { ...input, ...signals };
  }

  /** Startup reads what the reducer can't: which notifications are showing. */
  async function withNotificationState(state: ActiveState | null, input: SessionInput): Promise<SessionInput> {
    if (input.kind !== "startup" || input.corrupt === true) return input;
    if (state === null) {
      const ids = await ports.notifications.listIds().catch((): string[] => []);
      return { ...input, shownNotificationIds: ids };
    }
    if (state.session.state !== "ACTIVE") return input;
    // Unknown counts as shown: never risk a duplicate.
    const shown = await ports.notifications.exists(notificationIds(state.session.id).start).catch(() => true);
    return { ...input, startShown: shown };
  }

  async function step(state: ActiveState | null, hadRecord: boolean, raw: SessionInput): Promise<EngineReply> {
    const now = clock.now();
    const prefs = await readPrefs(repos.prefs);
    // Chrome reports "idle" only after idleThresholdSec without input: back-date it to
    // the last real input (the reducer clamps it to attentionSince / startedAt).
    const backdated: SessionInput =
      raw.kind === "idle" && raw.state === "idle" ? { ...raw, at: raw.at - prefs.idleThresholdSec * 1_000 } : raw;
    const input = await withNotificationState(state, await withSignals(state, backdated, prefs.idleThresholdSec));
    let result: ReduceResult;
    try {
      result = reduce(state, input, {
        now,
        privateNotifications: prefs.privateNotifications,
        defaultMode: prefs.defaultMode,
        // DRIFT_SPEC §3: the thresholds come from preferences, read per evaluation.
        driftThresholdSec: prefs.driftThresholdSec,
        recoveryThresholdSec: prefs.recoveryThresholdSec,
        newId,
        classify,
        // ALERT_SPEC §2 with the amended signature: preferences, the instant and the
        // context (an id source and the ceiling the shell can deliver) are bound here,
        // so the reducer keeps a two-argument pure port.
        decideAlert: (state, at) => options.decideAlert(state, prefs, at, { newId, maxLevel: maxAlertLevel }),
        ...(options.segmentCap !== undefined && { segmentCap: options.segmentCap }),
      });
    } catch {
      await appendDiag(repos.diag, ["E_REDUCER_THREW"]);
      return { ok: false, error: "internal" };
    }
    if (result.error !== undefined) {
      return { ok: false, error: result.error, ...(result.data !== undefined && { data: result.data }) };
    }
    const failed = await persist(state, hadRecord, result, now);
    if (failed !== null) return failed;
    // The gate follows the state, not the command: "on" only for an ACTIVE session
    // (OBSERVATION_SPEC §2.2), so null, ENDING, PAUSED and ON_BREAK all turn it off.
    notifyState(result.state);
    // D-067, as corrected: the notice belongs to the **mode and the ceiling**, not to a
    // clamp. A Strict session whose first (often only) alert is level 1 is never clamped
    // — level 1 is what this build can deliver — so a clamp-triggered notice would never
    // reach the one user §0 exists to protect. `ladderCapped` is true as soon as the
    // session exists, before any check-in is decided, and `addNotice` is idempotent, so
    // re-deciding it on every input costs nothing and survives a worker restart.
    const live = result.state;
    if (live !== null && live.session.state !== "ENDING" && ladderCapped(live.session.mode, maxAlertLevel)) {
      addNotice("alert_channel_unavailable", now);
    }
    await runEffects(result.effects, result.state, prefs.privateNotifications);
    return { ok: true, ...(result.data !== undefined && { data: result.data }) };
  }

  async function process(original: SessionInput): Promise<EngineReply> {
    if (options.safeMode === true && original.kind === "command") return { ok: false, error: "storage_error" };
    const input: SessionInput =
      options.safeMode === true && original.kind === "startup" ? { ...original, safeMode: true } : original;
    if (input.kind === "startup") await seedFromSnapshot();
    let read;
    try {
      read = await repos.active.get();
    } catch (error) {
      if (!isDeleted(error)) await appendDiag(repos.diag, [errorCode(error, "E_ACTIVE_READ")]);
      return { ok: false, error: "storage_error" };
    }
    if ("corrupt" in read) {
      // End the unreadable session first (stale_pause, no summary), then apply the input.
      const ended = await step(null, true, { kind: "startup", corrupt: true });
      if (input.kind === "startup" || !ended.ok) return ended;
      return step(null, false, input);
    }
    if ("state" in read && read.state.session.state === "ENDING" && input.kind !== "startup") {
      // Finish the ending first, then apply the input to what is left.
      await step(read.state, true, { kind: "startup" });
      let again;
      try {
        again = await repos.active.get();
      } catch (error) {
        if (!isDeleted(error)) await appendDiag(repos.diag, [errorCode(error, "E_ACTIVE_READ")]);
        return { ok: false, error: "storage_error" };
      }
      if ("state" in again) return step(again.state, true, input); // still ENDING: stop → ok, others invalid
      return process(input); // gone (or corrupt): handled as usual, no ENDING loop
    }
    return "state" in read ? step(read.state, true, input) : step(null, false, input);
  }

  return {
    enqueue: (input) =>
      serial(async () => {
        try {
          return await process(input);
        } catch {
          await appendDiag(repos.diag, ["E_ENGINE_FAILED"]);
          return { ok: false, error: "internal" } satisfies EngineReply;
        }
      }),
    currentCheckIn: () =>
      lastIntervention === undefined
        ? undefined
        : { interventionId: lastIntervention.interventionId, level: lastIntervention.level },
    checkInForNotification: (notificationId) => serial(() => resolveCheckIn(notificationId, repos)),
    run: (job) => serial(() => job(repos)),
  };
}
