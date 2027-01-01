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
  type SessionCommand,
  type SessionInput,
} from "../../core/session";
import type { Clock } from "../../core/clock";
import {
  HOUR_MS,
  RUNG_CHANNELS,
  ladderRungs,
  missingChannels,
  type AlertContext,
  type AlertDecision,
  type DeliverableChannels,
} from "../../core/policy";
import { parseMute } from "../../core/session/draft";
import { LIMITS } from "../../core/storage/validate";
import type {
  ActiveState,
  DeliveryChannel,
  InterventionLevel,
  InterventionRecord,
  Preferences,
} from "../../core/types";
import { errorCode } from "../storage/idb";
import type { OverlayRefusal } from "../adapters/overlay";
import type { DiagRepo, PrefsRepo } from "../storage/kvRepos";
import { STORAGE_DELETED } from "../storage/kvLock";
import type { StorageRepos } from "../storage/openStorage";
import { alertContent } from "./alerts";
import { createClassifier } from "./classifier";
import { recordDismissal } from "./dismissal";
import { text } from "./format";
import { showRecovery } from "./recovery";
import type { EffectPorts, SignalsPort, SoundRefusal } from "./ports";
import { buildSummaryAndPurgeRaw } from "./summary";

const SNAPSHOT_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** D-105's default: nothing is undetermined, so every absent channel is a real gap. */
const EMPTY_CHANNELS: DeliverableChannels = new Set<DeliveryChannel>();
/** Badge text colour (UX_GUIDELINES §2.1: white on every fill). */
export const BADGE_TEXT_COLOR = "#ffffff";

export type EngineRepos = Pick<
  StorageRepos,
  "active" | "prefs" | "diag" | "sessions" | "segments" | "interventions" | "quiet"
>;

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
   * The channels this shell can deliver a check-in through, **asked afresh for every
   * decision** (ALERT_SPEC §3, ADR-0009). It is a function and not a set on purpose: the
   * overlay's availability is a property of *this intervention*, not of the build or of
   * the session. The user can switch the overlay off or revoke a host permission between
   * two check-ins, and the drifted tab may be one no content script can run in, so a set
   * captured once at `createEngine` would be a cached answer to a question whose answer
   * changes. The engine calls it per decision and never stores what it returns.
   *
   * It is synchronous because the reducer's `decideAlert` port is: a classification and a
   * decision both happen inside one synchronous reduction. Whatever the shell needs to
   * answer it — the preference, the permission snapshot — it must already hold.
   *
   * **Required**, replacing D-073's optional `maxAlertLevel`, for D-073's own reason made
   * sharper. The old option could default to `DELIVERABLE_LEVEL_TODAY` because the honest
   * answer and the default were the same value. From Day 16 they are not: the only set a
   * default could name is the unconditional one, which omits the overlay this build has,
   * so a call site that forgot this option would silently stop delivering a channel that
   * exists and is tested — the D-072 fault ADR-0009 rejects by name. A stale call site
   * must fail to compile instead.
   */
  deliverableChannels: () => DeliverableChannels;
  /**
   * D-105 (B-022): the channels whose availability is **not yet determined** — asked, like
   * `deliverableChannels`, afresh at the moment the question is put.
   *
   * Absence from `deliverableChannels()` answers one question: "can this shell deliver that
   * channel for this intervention, right now?" At `session.start` the honest answer for the
   * overlay is neither yes nor no. Its availability is per page, the page comes from the
   * observation pipeline, and that pipeline is gated on an ACTIVE session — so at the
   * instant the session starts there is no observation and there cannot be one. Reporting
   * the overlay as *not deliverable* there is a false internal fact, and the session-start
   * ladder notice is built out of exactly that fact: it told a Strict user their rung 3 was
   * missing when nothing had yet been asked about it.
   *
   * So this set names what is merely unknown, and the ladder notice does not count an
   * unknown channel as a gap. It does **not** feed `deliverableChannels()` or any decision:
   * an undetermined channel is still not delivered, because a decision has to be made now
   * and a delivery has to name a page. It is only ever subtracted from what the user is
   * *told is missing*, which is the one place the difference between "no" and "not yet
   * asked" changes whether a sentence is true.
   *
   * Optional, defaulting to "everything absent is genuinely absent", which is what every
   * caller meant before this existed and is the conservative reading: a build that forgets
   * it over-reports a gap rather than hiding one.
   */
  undeterminedChannels?: () => DeliverableChannels;
};

export interface Engine {
  /** Queues one input; resolves with the reply once it has been processed. */
  enqueue(input: SessionInput): Promise<EngineReply>;
  /**
   * The check-in a clicked check-in notification stands for, read from **storage**
   * (D-079). A click gives a notification id and a button index and nothing else, and
   * the notification id is per session (`fb.alert.<sessionId>`), so the intervention it
   * belongs to has to be looked up — and it is looked up from storage, not from this
   * worker's memory, because a service worker dies while its notification stays on
   * screen. Answering from memory is unanswerable in exactly that case, which is the
   * whole defect D-079 fixed: a notification still on the user's screen, with a button
   * they are pressing now, did nothing at all. The memory-backed accessor that used to
   * sit here was removed by D-083, so that there is one way to ask this question and it
   * is the one that still works after a restart.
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
    pass: Pass,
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
        // D-087: the clamp's own raise site, and the one ALERT_SPEC §3 has described since
        // Day 15 while nothing implemented it. The decided level was above what the shell
        // could deliver, so this check-in did not escalate and the user is told why.
        //
        // **Why here and not in the reducer.** `clampedFrom` reaches the shell on this
        // effect and nowhere else, and the comment on `Effect.DeliverAlert` has always
        // said the shell is what turns it into this notice, because the shell is what
        // knows which channels exist (D-067). The reducer would have to be told.
        //
        // **Why before Chrome is asked.** `pending` is persisted before any effect runs,
        // so by the time this line executes the clamped decision is durable; whether the
        // notification is then shown is a different fact, and the `failed` path has its
        // own notice (`notifications_unavailable`). A clamp that Chrome refused is still a
        // clamp, and the message is about the ladder rather than about this one check-in.
        //
        // **Once per session, not once per clamped level.** `addNotice` is keyed by code
        // and is a no-op when the code is already there, so the two raise sites coalesce
        // and the earlier `at` — the session-start one, which the user can still act on by
        // changing mode — is the one that stands. Per-level raises would need distinct
        // codes in `snapshot.ts`, `messages.json` and the panel, to say the same sentence
        // twice: the notice is about a ladder that cannot reach its rungs, not about a
        // rung. A Strict episode can clamp at most twice in any case.
        //
        // **D-101: and only while nothing has been said about this ladder yet.** On a build
        // missing both channels the session-start site has already named the highest rung
        // given up (`overlay_disabled`, D-115) by the time any clamp runs — that block runs
        // ahead of the effects in the same input. The rung-2 clamp then sees a rung missing
        // the sound alone, and its sentence would be a second notice about one ladder,
        // spending the attention this product exists to protect.
        //
        // The guard is deliberately about **whether the ladder has been spoken for**, not
        // about which string won. That is what let it survive D-114 replacing one of the two
        // codes outright: `LADDER_NOTICE_CODES` is exhaustive over what `ladderNotice` can
        // say, not a list of the day's codes.
        //
        // **What is left for this site to do, after D-117.** The session-start gate now asks
        // about every rung, so for the **sound** it always gets there first and this site
        // adds nothing. It still speaks for the **overlay**, and for a reason specific to
        // it: the overlay's availability is a per-page fact, so at session start it is
        // *undetermined* and subtracted from that gate (D-105). Nothing is said then; a
        // level-3 decision later clamps on a real observation, and this is where it is
        // explained. The sound is never undetermined (B-022's narrow rule), which is exactly
        // why the two channels differ here. That path is the reason this raise site exists
        // (D-087) and it is still live.
        if (fx.clampedFrom !== undefined && !ladderAlreadySpoken()) {
          // D-094: which channel was clamped away decides which sentence is true.
          tellAboutLadder(
            missingChannels(clampedRungs(fx.level, fx.clampedFrom), options.deliverableChannels()),
            codes,
            clock.now(),
            pass.channelPrefs,
          );
        }
        // ALERT_SPEC §4.4 / D-080: durable **before** Chrome is asked, so a worker that
        // dies in the window between the two leaves a survivor that says so.
        await stampAttempt(state, fx.interventionId, codes);
        // Parked as `failed` **before** Chrome is asked, so that a throw anywhere in this
        // case leaves the conservative answer on the record: nobody can say it was shown.
        pass.notificationOutcome.set(fx.interventionId, "failed");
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
        pass.notificationOutcome.set(fx.interventionId, outcome);
        // D-093: when a `ShowOverlay` for this intervention is in the same pass, it queues
        // the one `confirm` once it knows its own outcome. Confirming here as well would
        // settle `pending` first and leave the overlay's result with nothing to settle.
        if (pass.overlayExpected.has(fx.interventionId) || pass.soundExpected.has(fx.interventionId)) return;
        // §4.3: the outcome comes back as its own input, so the counters move only after
        // a delivery that really happened. Queued and never awaited: effects run
        // **inside** the serial queue, and awaiting a job queued behind this one would
        // wedge the queue for the life of the worker (D-062).
        void settle({ kind: "confirm", interventionId: fx.interventionId, outcome });
        return;
      }
      case "ShowOverlay": {
        // The notification has already been attempted in this pass; `failed` is the answer
        // when it was not, and also when `DeliverAlert` never ran at all.
        const outcome = pass.notificationOutcome.get(fx.interventionId) ?? "failed";
        const port = ports.overlay;
        let shown = false;
        /** H2: the one refusal that is an outcome of the user's rather than a missing channel. */
        let navigatedAway = false;
        if (port === undefined) {
          // No overlay port is not a refusal: it is a build that has no overlay. It
          // delivers its notification and records exactly that, with no notice — there is
          // nothing to tell a user about a channel this build never had (D-088).
          codes.push("E_OVERLAY_NO_PORT");
        } else {
          const out = await port.show({
            interventionId: fx.interventionId,
            tabId: fx.tabId,
            taskLabel: fx.taskLabel,
          });
          if (out.ok) shown = true;
          else {
            // D-094: the two codes the panel has rendered since Day 13 and nothing has ever
            // raised. A refusal the adapter can name is the only moment the product knows
            // *why* the overlay did not appear, which is why the switch is here and not
            // where the ladder gate is consulted — at that point no attempt has been made.
            const code = OVERLAY_REFUSAL_NOTICE[out.refusal];
            if (code !== undefined) addNotice(code, clock.now());
            codes.push(OVERLAY_REFUSAL_DIAG[out.refusal]);
            navigatedAway = out.refusal === "dismissed";
          }
        }
        // One `confirm`, carrying both facts: what happened to the notification, and
        // whether the overlay really ran. `deliveredVia` is a fact again (D-088/D-093).
        const settled = settle({
          kind: "confirm",
          interventionId: fx.interventionId,
          outcome,
          ...(shown && { extraVia: ["overlay" as const] }),
        });
        /**
         * H2: **the navigation race records its outcome.**
         *
         * `dismissed` is the adapter's reading of a document that went away between the two
         * injection calls: `inject.ts` targets `documentIds`, so call 2 finds nothing to
         * configure and the nonce is forgotten. OVERLAY_SPEC §8.5 and API_CONTRACTS §4
         * item 8 both say that intervention **becomes `dismissed`** — and until now nothing
         * wrote it. `tabs.onUpdated` → `overlayTabGone` catches the same navigation only if
         * it lands in a narrow window, so the recorded outcome was nondeterministic, which
         * is worse than either answer consistently.
         *
         * **Why after `settled`.** The `InterventionRecord` this is about does not exist
         * yet: `confirm` emits the `RecordIntervention` that creates it, and `confirm` is
         * the input queued on the line above. Recording before it would find no record and
         * write nothing — the silent no-op this fix exists to remove. `settle` resolves once
         * that input has been processed, so the record is there; then `serial` queues this
         * write like any other job, behind anything else already waiting.
         *
         * **Why it cannot record twice.** `recordDismissal` refuses a record that already
         * carries a response, so whichever of this and `overlayTabGone` arrives second
         * writes nothing — and `overlayTabGone` usually finds nothing to begin with, because
         * the adapter forgot the nonce when call 2 failed. Never awaited: effects run inside
         * the serial queue, and awaiting a job queued behind this one would wedge it (D-062).
         *
         * The other four refusals record nothing. `permission_missing`, `unavailable_page`,
         * `not_hardened` and `failed` are all "the channel was not there", and the user
         * dismissed nothing in any of them; they have their notices and their diag codes.
         */
        if (navigatedAway) {
          void settled
            .then(() => serial(() => recordDismissal(repos, fx.interventionId, clock.now())))
            .catch(() => undefined);
        }
        return;
      }
      case "PlaySound": {
        /**
         * The level-2 sound (AUDIO_SPEC §4), mirroring `ShowOverlay` case for case — and
         * deliberately **not** mirroring anything else about it.
         *
         * What is the same: the notification's outcome was parked by `DeliverAlert` in this
         * pass, the port is asked and answers with a result rather than throwing, and the
         * one `confirm` is queued here carrying both facts, so `deliveredVia` names
         * `"sound"` only when a sound was really scheduled on a running context (D-088,
         * D-093). A refused sound and a played sound are different facts and the record
         * tells them apart.
         *
         * What is deliberately absent, and this is the point of the day: **nothing takes it
         * down again, and nothing reconciles it.** There is no TTL alarm, no `armTtl`, no
         * `forget`, no lifecycle module and no `removeStale` analogue in `onState`. A sound
         * ends by itself in under a second. ADR-0011 exists because the overlay's on-screen
         * presence was reconciled against `pending` — which means "a delivery was attempted"
         * and never "the user has not answered yet" — and it cost Day 16 its merge after a
         * browser measured the overlay living 6–21 ms. The overlay needed reconciling
         * because it *persists*. The sound does not, so the correct amount here is none.
         *
         * Also absent: a dismissal path. `recordDismissal` is about a user answering, or
         * navigating away from, something that was still on their screen; a tone that has
         * already finished cannot be dismissed, and there is no refusal here that is an
         * outcome of the user's in the way the overlay's `dismissed` is.
         *
         * **Mute needs no code here at all.** ADR-0010's mute is read by the policy, which
         * returns `silent("muted")` before any level is decided (`alert.ts`, ordering test
         * in `tests/unit/policy/order.test.ts`), so a muted session emits no `DeliverAlert`
         * and therefore no `PlaySound`. Suppressing the sound a second time in the shell
         * would be a second answer to a question already settled, and the two could disagree.
         */
        const outcome = pass.notificationOutcome.get(fx.interventionId) ?? "failed";
        const port = ports.sound;
        let played = false;
        if (port === undefined) {
          // Not a refusal: a build with no sound port delivers its notification and records
          // exactly that, with no notice — there is nothing to tell a user about a channel
          // this build never had (D-088). Every build before Day 17 is this case.
          codes.push("E_SOUND_NO_PORT");
        } else {
          const out = await port.play();
          if (out.ok) played = true;
          else codes.push(SOUND_REFUSAL_DIAG[out.refusal]);
        }
        void settle({
          kind: "confirm",
          interventionId: fx.interventionId,
          outcome,
          ...(played && { extraVia: ["sound" as const] }),
        });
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

  /**
   * D-094: refusal → the notice the panel renders, for the two refusals that name a
   * **channel the user could have had**.
   *
   * The other three get no notice, deliberately:
   *  - `not_hardened` is the product's own start-up race, not a fact about the user's
   *    browser, and there is no code for it. One check-in loses its overlay and the next
   *    has it. A diag code is the right surface for that; the panel is not.
   *  - `failed` is a transient `executeScript` error with nothing actionable in it.
   *  - `dismissed` means the document went away between the two injection calls, which is
   *    the adapter's own reading: nothing was unavailable, the page simply left.
   */
  const OVERLAY_REFUSAL_NOTICE: Readonly<Partial<Record<OverlayRefusal, Notice["code"]>>> = {
    permission_missing: "overlay_permission_missing",
    unavailable_page: "overlay_unavailable_page",
  };

  /** Codes only, never a host or a URL (SECURITY T17). */
  /**
   * AUDIO_SPEC §4: a refused sound leaves a diag code and **no notice**.
   *
   * No notice, because a refusal at *delivery* is a different fact from a ladder with a
   * hole in it, and only the second has a true sentence. `sound_disabled` says the sound is
   * turned off, which is a cause the ladder knows before anything is attempted — the
   * preference. The three refusals here are reached with the preference **on**: the sound
   * was switched off inside the window between the decision and the delivery, or the
   * document did not answer, or the reply made no sense. None of those is "turned off" as
   * the user would read it, and a notice that is false is worse than a diag code that is
   * only for us (D-114, and the architect's ruling on it).
   */
  const SOUND_REFUSAL_DIAG: Readonly<Record<SoundRefusal, string>> = {
    disabled: "E_SOUND_DISABLED",
    unavailable: "E_SOUND_UNAVAILABLE",
    failed: "E_SOUND_FAILED",
  };

  const OVERLAY_REFUSAL_DIAG: Readonly<Record<OverlayRefusal, string>> = {
    permission_missing: "E_OVERLAY_NO_PERMISSION",
    unavailable_page: "E_OVERLAY_PAGE",
    not_hardened: "E_OVERLAY_NOT_HARDENED",
    failed: "E_OVERLAY_FAILED",
    dismissed: "E_OVERLAY_DISMISSED",
  };

  /**
   * The sentences that are about the **ladder** rather than about one check-in or one page.
   * `ladderNotice` returns one of these or nothing, and D-101's rule is written over this
   * type rather than over either string.
   */
  type LadderNoticeCode = "overlay_disabled" | "sound_disabled";

  /**
   * D-094: which notice a ladder that cannot reach a rung earns — and the one case where
   * the honest answer is *none*.
   *
   * Both sentences can be true at once. D-094 settled that the notice is **one sentence
   * about the whole ladder**, not one per rung, so when more than one is true this function
   * has to choose — and the order below *is* that choice.
   *
   * ### The principle: the sentence names the **highest rung the user has given up** (D-115)
   * The ladder is ordered, so the gaps in it are ordered too, and the one worth a sentence
   * is the biggest thing the user is not getting. The overlay is rung 3 and the sound is
   * rung 2, so the overlay is asked about first. Both off names the overlay; neither off
   * says nothing at all.
   *
   * **This replaces D-098's reasoning, which expired the day the sound shipped.** D-098
   * ordered these branches by "the actionable sentence wins": `overlay_disabled` named
   * something the user could change and the sound's sentence — then "Check-in sounds aren't
   * in this version yet" — named a channel no build had, which was true and useless. That
   * argument needed one of the two to be unimplemented, and from Day 17 neither is: the only
   * way the sound is missing now is that the user switched it off, which is as actionable as
   * the overlay. So the tie-break is the ladder's own order rather than a property of which
   * channels happen to exist, which is also why it will still hold when a fourth channel
   * arrives. The order did not change; its justification did, and the old one is gone from
   * this file rather than left standing as history — `docs/DECISIONS/` is where history
   * lives, and a comment is an explanation of what the code does now.
   *
   * ### Why each branch needs its preference
   * Each sentence says "turned off", so each may only be raised when that preference really
   * is off. The alternative cause is different for the two and neither is nameable here:
   *
   * - the **overlay** can be missing with `prefs.overlay.enabled` true because of a missing
   *   host permission or a page that cannot host one — a per-page fact, which genuinely
   *   cannot be known before a `ShowOverlay` has been attempted. The refusal path above
   *   names it exactly, once a level-3 check-in is really tried.
   * - the **sound** can be missing with `prefs.sound.enabled` true only where the offscreen
   *   API is absent, which on any browser that can install this extension it is not
   *   (`minimum_chrome_version` 120; the API shipped in 109). Reachable in principle, never
   *   in practice, and "turned off" would be a lie there.
   *
   * Both of those fall through to a diag code, which is the honest answer: we know a rung is
   * unreachable and we have no true sentence for why.
   */
  function ladderNotice(
    missing: readonly DeliveryChannel[],
    enabled: { overlay: boolean; sound: boolean },
  ): LadderNoticeCode | undefined {
    if (missing.includes("overlay") && !enabled.overlay) return "overlay_disabled";
    if (missing.includes("sound") && !enabled.sound) return "sound_disabled";
    return undefined;
  }

  /**
   * D-101: **one ladder sentence per session**, and the way to ask whether it has been said.
   *
   * The registry is a `Record` over `LadderNoticeCode` rather than a list, so it is
   * exhaustive by construction: the day `ladderNotice` learns a third sentence, its return
   * type gains a member and this stops compiling until that member is here. A hand-kept
   * list is the version of this that silently stops covering the newest code.
   */
  const LADDER_NOTICE_CODES: Readonly<Record<LadderNoticeCode, true>> = {
    overlay_disabled: true,
    sound_disabled: true,
  };

  /** Whether this session has already been told something about its ladder. */
  const ladderAlreadySpoken = (): boolean => notices.some((n) => Object.hasOwn(LADDER_NOTICE_CODES, n.code));

  /** The rungs a clamp gave up: everything above what was delivered, up to what was decided. */
  function clampedRungs(level: InterventionLevel, clampedFrom: InterventionLevel): InterventionLevel[] {
    const out: InterventionLevel[] = [];
    for (const rung of [1, 2, 3] as const) {
      if (rung > level && rung <= clampedFrom) out.push(rung);
    }
    return out;
  }

  /**
   * Raises the ladder notice for `missing`, and pushes a diag code when there was nothing
   * true to say. The code is the only trace of the gap `ladderNotice` describes, so it is
   * recorded on both paths rather than only on the clamp.
   */
  function tellAboutLadder(
    missing: readonly DeliveryChannel[],
    codes: string[],
    at: number,
    enabled: { overlay: boolean; sound: boolean },
  ): void {
    const code = ladderNotice(missing, enabled);
    if (code !== undefined) {
      addNotice(code, at);
      return;
    }
    // A rung we know is unreachable and have no true sentence for. One code per channel,
    // because "which channel" is the whole content of the answer.
    if (missing.includes("overlay")) codes.push("E_OVERLAY_CHANNEL_ABSENT");
    if (missing.includes("sound")) codes.push("E_SOUND_CHANNEL_ABSENT");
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
    ShowOverlay: "E_FX_OVERLAY",
    PlaySound: "E_FX_SOUND",
    RecordIntervention: "E_FX_INTERVENTION",
    RaiseNotice: "E_FX_NOTICE",
    AppendSegment: "E_FX_SEGMENT",
    // A thrown close is a segment write that really failed (OBSERVATION_SPEC §7 lists
    // no separate code for it; `E_FX_SEGMENT_STALE` is for a refused, not a failed, close).
    CloseSegment: "E_FX_SEGMENT",
    Diag: "E_FX_DIAG",
  };

  /**
   * D-093: one `pending` gets **one** `confirm`, and when a level-3 decision emits both
   * `DeliverAlert` and `ShowOverlay` the two effects between them know one fact each.
   *
   * So the notification's outcome is parked here by `DeliverAlert` and read by
   * `ShowOverlay`, which queues the single `confirm` carrying both. Without this the two
   * effects would queue two confirms, the first would settle `pending`, the second would
   * find nothing to settle, and the overlay's outcome would be dropped on the floor —
   * which is the defect D-093 names, in its exact mechanism.
   *
   * It is scoped to one `runEffects` pass, which runs inside the engine's serial queue, so
   * there is never a second pass interleaved with this one.
   */
  type Pass = {
    notificationOutcome: Map<string, "shown" | "failed">;
    overlayExpected: ReadonlySet<string>;
    /**
     * The same arrangement for the sound (AUDIO_SPEC §4). `RUNG_CHANNELS` is not
     * cumulative, so at most one of `PlaySound` and `ShowOverlay` is ever in a pass — but
     * `DeliverAlert` must not assume that, because the fact it needs is "is some other
     * delivery effect for this intervention going to queue the `confirm`", and neither of
     * the two sets answers that on its own.
     */
    soundExpected: ReadonlySet<string>;
    /**
     * D-096 / D-114: the two preferences that tell "turned off" from "refused". Each ladder
     * sentence says "turned off", so neither may be raised without the preference it names.
     */
    channelPrefs: { overlay: boolean; sound: boolean };
  };

  async function runEffects(
    effects: readonly Effect[],
    state: ActiveState | null,
    privateNotifications = false,
    channelPrefs: { overlay: boolean; sound: boolean } = { overlay: false, sound: false },
  ): Promise<void> {
    const codes: string[] = [];
    const pass: Pass = {
      notificationOutcome: new Map(),
      overlayExpected: new Set(effects.flatMap((fx) => (fx.type === "ShowOverlay" ? [fx.interventionId] : []))),
      soundExpected: new Set(effects.flatMap((fx) => (fx.type === "PlaySound" ? [fx.interventionId] : []))),
      channelPrefs,
    };
    for (const fx of effects) {
      try {
        await runEffect(fx, state, codes, privateNotifications, pass);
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

  /**
   * ADR-0010 / D-086: what a new session inherits from the hour before it.
   *
   * `session.start` builds `policy` from scratch, which used to clear the hourly cap and
   * throw away a mute the user had set. Two values come back, by two different routes,
   * because they are two different kinds of thing.
   *
   * **The hourly cap is derived, never stored.** Every delivery already leaves an
   * `InterventionRecord` with a `createdAt`, so the count of the last hour needs no new
   * field: the sessions that *ended* inside the hour are found through the `endedAt` index
   * that already exists, their interventions are read by `sessionId`, and the ones whose
   * `createdAt` falls inside the hour seed `deliveredAt`. No schema bump, no migration,
   * and automatically right after a crash or a browser restart, because the source of
   * truth is the same durable record the summary counts.
   *
   * **The mute is read, because nothing can reconstruct an intention.** Only a timed mute
   * is ever on the key (see `rememberMute`), and it is kept only while it is still running.
   *
   * Failure here is not a failed start. A session that begins with an empty `deliveredAt`
   * is the behaviour of every build before this one; refusing to start because a read of
   * last hour's history failed would be a worse answer than starting slightly too
   * generous, and FR-I7's hard ceiling still applies to this session's own deliveries.
   */
  async function carriedPolicy(next: ActiveState, now: number): Promise<ActiveState> {
    const cut = now - HOUR_MS;
    let deliveredAt: number[] = [];
    try {
      const sessions = repos.sessions;
      const interventions = repos.interventions;
      if (sessions !== null && interventions !== null) {
        // Newest first by [endedAt, id]. An hour bounds this to the handful of sessions
        // that can have ended inside it; the walk stops at the first one that is older.
        const recent = await sessions.list();
        const ids: string[] = [];
        for (const r of recent) {
          if (r.endedAt < cut) break;
          ids.push(r.id);
        }
        const perSession = await Promise.all(ids.map((id) => interventions.listForSession(id)));
        deliveredAt = perSession
          .flat()
          .map((r) => r.createdAt)
          .filter((at) => at >= cut)
          .sort((a, b) => a - b);
        // The stored-data validator caps `deliveredAt` at 50 (DATA_MODEL §8.1), and a
        // state over the cap is *refused*, which would turn a generous carry into a
        // failed start. The hourly ceiling is 6, so reaching 50 means records written by
        // a build with another cap; the newest are the ones the hour is about.
        if (deliveredAt.length > LIMITS.deliveredAt) deliveredAt = deliveredAt.slice(-LIMITS.deliveredAt);
      }
    } catch (error) {
      if (isDeleted(error)) throw error;
      await appendDiag(repos.diag, ["E_CARRY_READ_FAILED"]);
      deliveredAt = [];
    }
    let mutedUntil: number | null = null;
    try {
      mutedUntil = await repos.quiet.get();
    } catch (error) {
      if (isDeleted(error)) throw error;
      await appendDiag(repos.diag, ["E_CARRY_READ_FAILED"]);
    }
    const last = deliveredAt.at(-1);
    return {
      ...next,
      policy: {
        ...next.policy,
        deliveredAt,
        ...(last !== undefined && { lastDeliveredAt: last }),
        ...(mutedUntil !== null && mutedUntil > now && { mutedUntil }),
      },
    };
  }

  /**
   * ADR-0010 / D-086: the mute is written when it is **set**, not when the session ends,
   * so a worker that dies between the two loses nothing.
   *
   * **Only a timed mute carries.** The distinction has to be made here, at the write,
   * because it does not exist anywhere in the state: `policy.mutedUntil` is one instant
   * and, as `repinSessionMute` says in the reducer, "there is no field saying what it was
   * pinned to". A "rest of this session" mute (`minutes: -1`) stores the session's end,
   * and a timed mute stores `now + minutes`; told only those two numbers, nothing can say
   * which is which. The **command** can: its `minutes` carries the user's intention, and
   * the engine is the layer that sees the command. Guessing from the state instead — "is
   * `mutedUntil` exactly the session end?" — is the heuristic `repinSessionMute` uses, and
   * it is sound there only because its false positive *adds* quiet. Here the same guess
   * would throw a timed mute away, which is the direction ALERT_SPEC §1.1 forbids.
   *
   * `parseMute` is the reducer's own parser, so the sign read here is the sign the reducer
   * acted on; there is no second interpretation of the payload.
   *
   * - `minutes > 0` — a timed mute: store the instant the reducer settled on.
   * - `minutes < 0` — pinned to this session: **remove** the key. Not "leave it alone":
   *   the user has just replaced whatever mute they had, and a stale timed mute left
   *   behind would come back in the next session as a decision they had overridden.
   * - `minutes === 0` — unmute: remove the key, for the same reason.
   *
   * A failed write is not a failed command. The mute is already in effect for this
   * session, in state that has been persisted; what is lost is only its survival of the
   * session's end, and telling the user their mute failed would be false.
   */
  async function rememberMute(command: SessionCommand, next: ActiveState | null): Promise<void> {
    const parsed = parseMute(command.payload);
    if (!parsed.ok) return; // The reducer refused it too; nothing was muted.
    try {
      const mutedUntil = next?.policy.mutedUntil;
      if (parsed.value.minutes > 0 && mutedUntil !== undefined) await repos.quiet.set(mutedUntil);
      else await repos.quiet.clear();
    } catch (error) {
      if (isDeleted(error)) throw error;
      await appendDiag(repos.diag, ["E_QUIET_WRITE_FAILED"]);
    }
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
        // context (an id source and the channels the shell can deliver) are bound here,
        // so the reducer keeps a two-argument pure port. `deliverableChannels()` is called
        // inside this closure, i.e. once per decision and not once per engine, because
        // ADR-0009 makes the overlay's availability a per-intervention fact.
        decideAlert: (state, at) =>
          options.decideAlert(state, prefs, at, { newId, channels: options.deliverableChannels() }),
        ...(options.segmentCap !== undefined && { segmentCap: options.segmentCap }),
      });
    } catch {
      await appendDiag(repos.diag, ["E_REDUCER_THREW"]);
      return { ok: false, error: "internal" };
    }
    if (result.error !== undefined) {
      return { ok: false, error: result.error, ...(result.data !== undefined && { data: result.data }) };
    }
    // ADR-0010: a session that has just been created inherits the hour before it. This
    // runs **before** `persist`, so the carried values are in the record from the first
    // write and in the snapshot the effects publish — a second write would be a window in
    // which the cap was empty.
    if (input.kind === "command" && input.command.type === "session.start" && result.state !== null) {
      result = { ...result, state: await carriedPolicy(result.state, now) };
    }
    const failed = await persist(state, hadRecord, result, now);
    if (failed !== null) return failed;
    // The gate follows the state, not the command: "on" only for an ACTIVE session
    // (OBSERVATION_SPEC §2.2), so null, ENDING, PAUSED and ON_BREAK all turn it off.
    notifyState(result.state);
    // D-067, as corrected: the notice belongs to the **mode and the channel set** as well
    // as to a clamp. A Strict session whose first (often only) alert is level 1 is never
    // clamped — level 1 is what this build can deliver — so a clamp-triggered notice alone
    // would never reach the one user §0 exists to protect. `ladderCapped` is true as soon
    // as the session exists, before any check-in is decided, and `addNotice` is idempotent,
    // so re-deciding it on every input costs nothing and survives a worker restart.
    //
    // D-087: this is **one of two** raise sites. Since D-117 it asks about every rung of the
    // mode's ladder, so a Strict session whose rung 2 is a hole is told here, before its
    // first check-in, rather than only by the other site in `DeliverAlert` after one has
    // already arrived wrong.
    // ADR-0010: and the mute the user has just set outlives this session. After `persist`,
    // because the instant written here is the one that was just made durable in state.
    if (input.kind === "command" && input.command.type === "mute.set") {
      await rememberMute(input.command, result.state);
    }
    const live = result.state;
    if (live !== null && live.session.state !== "ENDING") {
      const channels = options.deliverableChannels();
      /**
       * **The gate and the sentence read one fact (D-117).**
       *
       * "Is there anything to say" and "what is it" are two questions about one ladder, and
       * until today they were answered over different rungs: the gate was `ladderCapped`,
       * which asked about the **top rung alone**, while `ladderNotice` weighed every rung
       * the user had given up. So a Strict user with the overlay on and the sound switched
       * off was not "capped" — rung 3 was reachable — and heard nothing until a check-in had
       * already arrived without its sound. `ladderCapped` now asks about every rung
       * (`alert.ts`), and this site derives both answers from the one `missing` below.
       *
       * It gates on `missing` rather than calling `ladderCapped` because `missing` is the
       * **narrower** question, and the narrowing is load-bearing:
       *
       * D-105: a channel whose availability is not yet *determined* is not a channel this
       * ladder is missing. This is the site that runs before any page is in hand —
       * `session.start` is the first input of the session and the observation pipeline only
       * opens once the session is ACTIVE — so it is where "absent" and "not yet asked" come
       * apart. Subtracting inside the gate rather than after it means the gate can never
       * open on a channel nobody has asked about, which is B-024 approached from the other
       * side: an undetermined overlay must not become a rung the user is told they gave up.
       * The clamp site in `DeliverAlert` needs none of this — it is downstream of a real
       * drift and therefore of a real observation, so its set has nothing unknown in it.
       *
       * The branch **order** inside `ladderNotice` is untouched (D-115, B-015).
       */
      const unknown = options.undeterminedChannels?.() ?? EMPTY_CHANNELS;
      const missing = missingChannels(ladderRungs(live.session.mode), channels).filter((c) => !unknown.has(c));
      if (missing.length > 0) {
        const ladderCodes: string[] = [];
        tellAboutLadder(missing, ladderCodes, now, { overlay: prefs.overlay.enabled, sound: prefs.sound.enabled });
        if (ladderCodes.length > 0) await appendDiag(repos.diag, ladderCodes);
      }
    }
    await runEffects(result.effects, result.state, prefs.privateNotifications, {
      overlay: prefs.overlay.enabled,
      sound: prefs.sound.enabled,
    });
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
    checkInForNotification: (notificationId) => serial(() => resolveCheckIn(notificationId, repos)),
    run: (job) => serial(() => job(repos)),
  };
}
