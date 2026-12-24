/**
 * "Delete all data", the engine-side steps (DATA_MODEL §6, OBSERVATION_SPEC §6, AC-12).
 *
 *   1. Set the session to ENDING with reason `deleted_all` — **no summary**.
 *   2. Clear every alarm by name, every `fb.*` notification by id, the badge, the
 *      action title and the context-menu state.
 *   3. Remove any overlay (best effort, only where injected) and close the offscreen
 *      document if one is open.
 *   4–6. `deleteAllStorage` (already built): IndexedDB, storage.local + prefs,
 *      storage.session + empty snapshot.
 *   7. Report `canRevokeHost` so the page can offer a revoke button; the SW never
 *      calls `permissions.remove` itself, because that needs a user gesture.
 *
 * **Every step is attempted even if an earlier one failed**, and the reply lists the
 * failed steps. Steps 1–3 run inside the engine queue (`engine.run`), so no in-flight
 * observation can re-open a session mid-deletion; the delete epoch (DATA_MODEL §8.1)
 * covers the storage side.
 */
import { ALARM_NAMES, notificationIds } from "../../core/session";
import type { ActiveState } from "../../core/types";
import { deleteAllStorage, type DeleteStep } from "../storage/deleteAll";
import type { KvArea } from "../storage/kv";
import { KEY_PREFS } from "../storage/kvRepos";
import type { Engine, EngineRepos } from "./engine";
import { text } from "./format";
import type { DeletePorts, EffectPorts } from "./ports";

/** The engine-side step names (the storage ones come from deleteAll.ts). */
export type FlowStep =
  | "session_ending"
  | "clear_alarms"
  | "clear_notifications"
  | "clear_action"
  | "clear_context_menus"
  | "remove_overlay"
  | "close_offscreen"
  | "host_permission"
  | DeleteStep;

export type DeleteAllResult = {
  failed: FlowStep[];
  /** True when the optional host permission is held (step 7). */
  canRevokeHost: boolean;
};

export type DeleteAllFlowDeps = {
  engine: Engine;
  ports: EffectPorts;
  deletePorts?: DeletePorts;
  local: KvArea;
  session: KvArea;
  idbFactory: IDBFactory;
  /** Closes every IndexedDB connection this context holds. */
  closeFns: readonly (() => void)[];
  now: () => number;
  blockedTimeoutMs?: number;
  /**
   * Closes the observation gate and clears the in-memory dedup map. Called in step 1,
   * inside the queue (review M4): the gate is what actually stops the pipeline, so the
   * flow must not depend on the ENDING write having happened.
   */
  closeObservation?: () => void;
};

/** The action title for "no session", from the message bank (as `presentation(null)` uses). */
const idleActionTitle = (): string => text("tooltip.none", {});

export async function runDeleteAll(
  deps: DeleteAllFlowDeps,
  options: { resetPreferences: boolean },
): Promise<DeleteAllResult> {
  const failed: FlowStep[] = [];
  const attempt = async (step: FlowStep, run: () => Promise<unknown>): Promise<void> => {
    try {
      await run();
    } catch {
      failed.push(step);
    }
  };

  // ---- preferences, read **outside** the steps (m11) ----
  // `keepPrefs` needs this value; reading it inside step 1's attempt meant a step-1
  // failure (a rejected queue, a failed ENDING write) cost the user their settings.
  let prefs: unknown;
  try {
    prefs = (await deps.engine.run((repos: EngineRepos) => repos.prefs.get())).prefs;
  } catch {
    // The queue itself is the usual reason this fails, and it is also the one case
    // where the old order lost the value: fall back to the raw record, which this flow
    // already holds and is about to clear. `deleteAllStorage` validates it strictly.
    try {
      prefs = await deps.local.get(KEY_PREFS);
    } catch {
      prefs = undefined;
    }
  }

  let sessionId: string | null = null;
  let ranEngineSteps = false;

  /** Steps 1–3. §6 puts all three inside the queue, so no in-flight observation can
   * re-open a session mid-deletion (review M4). */
  const engineSteps = async (repos: EngineRepos | null): Promise<void> => {
    ranEngineSteps = true;

    // ---- step 1: the gate closes first, then ENDING, reason deleted_all, no summary ----
    // Closing the gate and clearing the dedup memory here is what actually stops the
    // pipeline; the ENDING write merely records why. The reducer's normal end path
    // would emit BuildSummaryAndPurgeRaw, and a deletion must save nothing, so the
    // record is written directly and then removed by step 5.
    try {
      deps.closeObservation?.();
    } catch {
      // Best effort: a broken hook must not stop the rest of the deletion.
    }
    if (repos !== null) {
      await attempt("session_ending", async () => {
        const read = await repos.active.get();
        if (!("state" in read)) return;
        const st: ActiveState = read.state;
        sessionId = st.session.id;
        if (st.session.state === "ENDING") return;
        const at = Math.max(deps.now(), st.lastSeenAt);
        await repos.active.put({
          ...st,
          lastSeenAt: at,
          session: {
            ...st.session,
            state: "ENDING",
            pauses: st.session.pauses.map((p) => (p.to === undefined ? { ...p, to: Math.max(p.from, at) } : p)),
            ending: { endReason: "deleted_all", endedAt: at },
          },
        });
      });
    }

    // ---- step 2: alarms, notifications, badge, action title, context menus ----
    for (const name of ALARM_NAMES) {
      await attempt("clear_alarms", () => deps.ports.alarms.clear(name));
    }
    const ids = new Set<string>();
    await attempt("clear_notifications", async () => {
      for (const id of await deps.ports.notifications.listIds()) if (id.startsWith("fb.")) ids.add(id);
    });
    if (sessionId !== null) for (const id of Object.values(notificationIds(sessionId))) ids.add(id);
    for (const id of ids) {
      await attempt("clear_notifications", () => deps.ports.notifications.clear(id));
    }
    await attempt("clear_action", () => deps.ports.action.setBadgeText(""));
    await attempt("clear_action", () => deps.ports.action.setTitle(idleActionTitle()));
    const menus = deps.deletePorts?.contextMenus;
    if (menus !== undefined) await attempt("clear_context_menus", () => menus.removeAll());

    // ---- step 3: overlay and offscreen document ----
    const teardown = deps.deletePorts?.teardown;
    if (teardown !== undefined) {
      await attempt("remove_overlay", () => teardown.removeOverlays());
      await attempt("close_offscreen", () => teardown.closeOffscreen());
    }
  };

  try {
    await deps.engine.run((repos: EngineRepos) => engineSteps(repos));
  } catch {
    // The queue itself failed. Step 1 cannot run, but 2 and 3 still must: a deletion
    // that leaves alarms and notifications behind is worse than one outside the queue.
    failed.push("session_ending");
    if (!ranEngineSteps) await engineSteps(null);
  }

  // ---- steps 4–6: the storage layer ----
  const storage = await deleteAllStorage({
    local: deps.local,
    session: deps.session,
    idbFactory: deps.idbFactory,
    closeFns: deps.closeFns,
    keepPrefs: !options.resetPreferences,
    ...(prefs !== undefined && { prefs }),
    now: deps.now,
    ...(deps.blockedTimeoutMs !== undefined && { blockedTimeoutMs: deps.blockedTimeoutMs }),
  });
  failed.push(...storage.failed);

  // ---- step 7: can the page offer to revoke the optional host permission? ----
  let canRevokeHost = false;
  const permissions = deps.deletePorts?.permissions;
  if (permissions !== undefined) {
    await attempt("host_permission", async () => {
      canRevokeHost = await permissions.hasHostPermission();
    });
  }
  // m10: one entry per failed step, in the order the steps ran. A step is attempted
  // several times (one alarm name, one notification id each), and the page shows this
  // list to the user: "clear_notifications" five times says nothing extra.
  return { failed: [...new Set(failed)], canRevokeHost };
}
