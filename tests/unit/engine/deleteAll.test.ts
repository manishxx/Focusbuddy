// DATA_MODEL §6 / OBSERVATION_SPEC §6: data.deleteAll steps 1–3 and 7 around the
// storage steps 4–6. Every step is attempted even if an earlier one failed, the
// reply lists the failures, and `canRevokeHost` says whether the page may offer a
// revoke button.
import { describe, expect, it } from "vitest";
import { defaultPreferences } from "../../../src/core/storage/defaults";
import { runDeleteAll, type DeleteAllFlowDeps } from "../../../src/shell/engine/deleteAllFlow";
import type { DeletePorts } from "../../../src/shell/engine/ports";
import { KEY_ACTIVE, KEY_PREFS } from "../../../src/shell/storage/kvRepos";
import { memoryKv, type MemoryKv } from "../../../src/shell/storage/memoryKv";
import { command, engineFor, fakePorts, harness, sessionIdOf, startDraft, T0, type FakePorts } from "./fakes";

type Rig = {
  deps: DeleteAllFlowDeps;
  ports: FakePorts;
  log: string[];
  local: MemoryKv;
  session: MemoryKv;
  sessionId: string;
  active: () => Promise<unknown>;
  segments: () => Promise<unknown[]>;
};

async function rig(over: { deletePorts?: DeletePorts; withSession?: boolean } = {}): Promise<Rig> {
  const local = memoryKv();
  const h = await harness(local);
  const log: string[] = [];
  // Every write of the ENDING record shows up in the one log, so the order assertions
  // can place step 1 against steps 2, 3 and 7.
  const set = local.set.bind(local);
  local.set = async (key, value) => {
    if (key === KEY_ACTIVE) log.push("active.put");
    await set(key, value);
  };
  const ports = fakePorts(log);
  const engine = engineFor(h, ports);
  let sessionId = "";
  if (over.withSession !== false) {
    const start = await engine.enqueue(command("session.start", startDraft));
    sessionId = sessionIdOf(start);
    h.clock.advance(60_000);
    await engine.enqueue({
      kind: "observation",
      obs: {
        tabId: 7,
        host: "docs.example.com",
        at: T0 + 60_000,
        flags: { excluded: false, internal: false, placeholder: false, ephemeral: false },
      },
    });
  }
  const session = memoryKv();
  const deletePorts: DeletePorts = over.deletePorts ?? {
    contextMenus: { removeAll: () => (log.push("menus.removeAll"), Promise.resolve()) },
    teardown: {
      removeOverlays: () => (log.push("overlay.remove"), Promise.resolve()),
      closeOffscreen: () => (log.push("offscreen.close"), Promise.resolve()),
    },
    permissions: { hasHostPermission: () => (log.push("permissions.contains"), Promise.resolve(true)) },
  };
  return {
    log,
    ports,
    local,
    session,
    sessionId,
    active: () => local.get(KEY_ACTIVE),
    segments: async () => (await h.repos.segments?.listForSession(sessionId)) ?? [],
    deps: {
      engine,
      ports,
      deletePorts,
      local,
      session,
      idbFactory: h.factory,
      closeFns: [h.close],
      now: () => h.clock.now(),
      blockedTimeoutMs: 200,
      closeObservation: () => log.push("gate.closed"),
    },
  };
}

/** The index of a log entry, for the order assertions (-1 when it never happened). */
const at = (log: readonly string[], entry: string): number => log.indexOf(entry);

describe("the happy path", () => {
  it("runs every step in order and deletes everything", async () => {
    const r = await rig();
    expect(await r.segments()).toHaveLength(1);
    r.log.length = 0; // from here the log is the deletion's own, in order
    const out = await runDeleteAll(r.deps, { resetPreferences: false });
    expect(out.failed).toEqual([]);
    expect(out.canRevokeHost).toBe(true);
    // Step 1 ran inside the queue, then step 5 removed the record entirely.
    expect(await r.active()).toBeUndefined();
    // Steps 2–3.
    for (const name of ["fb.tick", "fb.sessionEnd", "fb.breakEnd", "fb.breakPrompt", "fb.stalePause"]) {
      expect(r.log).toContain(`alarm.clear:${name}`);
    }
    expect(r.log).toContain(`notify.clear:fb.start.${r.sessionId}`);
    expect(r.log).toContain("badge:");
    expect(r.log).toContain("menus.removeAll");
    expect(r.log).toContain("overlay.remove");
    expect(r.log).toContain("offscreen.close");
    expect(r.log).toContain("permissions.contains");
    // ... "in order" now actually asserts the order (review, test quality): the gate
    // closes first, then step 2 (alarms → notifications → badge → title → menus),
    // then step 3 (overlay → offscreen), and step 7 last of all.
    const order = [
      "gate.closed",
      "active.put",
      "alarm.clear:fb.tick",
      `notify.clear:fb.start.${r.sessionId}`,
      "badge:",
      "title",
      "menus.removeAll",
      "overlay.remove",
      "offscreen.close",
      "permissions.contains",
    ];
    for (let i = 1; i < order.length; i++) {
      const [previous, next] = [order[i - 1] ?? "", order[i] ?? ""];
      expect(at(r.log, previous), `${previous} before ${next}`).toBeGreaterThanOrEqual(0);
      expect(at(r.log, next), `${previous} before ${next}`).toBeGreaterThan(at(r.log, previous));
    }
    // Step 5 kept preferences; step 6 republished an empty snapshot.
    expect(await r.local.get(KEY_PREFS)).toBeDefined();
    expect(await r.session.get("ui.snapshot")).toMatchObject({ v: 1, session: null, notices: [] });
    expect(r.local.keys()).toEqual([KEY_PREFS]);
  });

  it("no summary is written: the session is ENDING, not summarised", async () => {
    const r = await rig();
    // Freeze storage.local after step 1 so the ENDING record can be inspected.
    const seen: unknown[] = [];
    const set = r.local.set.bind(r.local);
    r.local.set = async (key, value) => {
      if (key === KEY_ACTIVE) seen.push(value);
      await set(key, value);
    };
    await runDeleteAll(r.deps, { resetPreferences: true });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ session: { state: "ENDING", ending: { endReason: "deleted_all" } } });
    expect(r.log).not.toContain("summary");
  });

  it("resetPreferences: true wipes preferences too", async () => {
    const r = await rig();
    const out = await runDeleteAll(r.deps, { resetPreferences: true });
    expect(out.failed).toEqual([]);
    expect(r.local.keys()).toEqual([]);
  });

  it("works with no session at all", async () => {
    const r = await rig({ withSession: false });
    const out = await runDeleteAll(r.deps, { resetPreferences: false });
    expect(out.failed).toEqual([]);
    expect(await r.active()).toBeUndefined();
  });

  it("the optional ports are optional: no context menus, overlay or permissions", async () => {
    const r = await rig({ deletePorts: {} });
    const out = await runDeleteAll(r.deps, { resetPreferences: false });
    expect(out.failed).toEqual([]);
    expect(out.canRevokeHost).toBe(false);
  });

  it("canRevokeHost is false when the host permission is not held", async () => {
    const r = await rig({ deletePorts: { permissions: { hasHostPermission: () => Promise.resolve(false) } } });
    expect((await runDeleteAll(r.deps, { resetPreferences: false })).canRevokeHost).toBe(false);
  });
});

describe("the steps run inside the queue (review M4)", () => {
  it("steps 1\u20133 all happen between entering and leaving engine.run", async () => {
    const r = await rig();
    const inner = r.deps.engine;
    r.log.length = 0;
    r.deps = {
      ...r.deps,
      engine: {
        ...inner,
        run: async (job) => {
          r.log.push("queue.enter");
          try {
            return await inner.run(job);
          } finally {
            r.log.push("queue.exit");
          }
        },
      },
    };
    await runDeleteAll(r.deps, { resetPreferences: false });
    // The first enter/exit pair is the preferences read (m11), the second the steps.
    const enter = r.log.indexOf("queue.enter", r.log.indexOf("queue.exit"));
    const exit = r.log.indexOf("queue.exit", enter);
    expect(enter).toBeGreaterThan(0);
    expect(exit).toBeGreaterThan(enter);
    for (const entry of ["gate.closed", "active.put", "alarm.clear:fb.tick", "menus.removeAll", "offscreen.close"]) {
      const i = at(r.log, entry);
      expect(i, entry).toBeGreaterThan(enter);
      expect(i, entry).toBeLessThan(exit);
    }
    // Step 7 is outside the queue, as \u00a76 has it.
    expect(at(r.log, "permissions.contains")).toBeGreaterThan(exit);
  });

  it("the gate is closed in step 1, even when the ENDING write fails", async () => {
    const r = await rig();
    const set = r.local.set.bind(r.local);
    r.local.set = (key, value) => (key === KEY_ACTIVE ? Promise.reject(new Error("disk")) : set(key, value));
    const out = await runDeleteAll(r.deps, { resetPreferences: false });
    expect(out.failed).toContain("session_ending");
    // The gate, not the ENDING record, is what stops the pipeline.
    expect(r.log).toContain("gate.closed");
    expect(await r.local.get(KEY_PREFS)).toBeDefined();
  });

  // m11: the preferences read must not ride on step 1. With the queue broken, the old
  // order left `prefs` undefined, so `prefs_restore` failed and the user lost every
  // setting they had — on a "delete my data, keep my preferences" request.
  it("keeps preferences when the queue itself fails (m11)", async () => {
    const r = await rig();
    // The user has saved settings: a prefs record exists on disk.
    const before = { ...defaultPreferences(), retentionDays: 42 };
    await r.local.set(KEY_PREFS, before);
    r.deps = { ...r.deps, engine: { ...r.deps.engine, run: () => Promise.reject(new Error("queue")) } };
    const out = await runDeleteAll(r.deps, { resetPreferences: false });
    expect(out.failed).toContain("session_ending");
    expect(out.failed).not.toContain("prefs_restore");
    expect(await r.local.get(KEY_PREFS)).toEqual(before);
  });
});

describe("every step is attempted even if an earlier one failed", () => {
  it("a failing step 1 does not stop steps 2–7", async () => {
    const r = await rig();
    r.deps = { ...r.deps, engine: { ...r.deps.engine, run: () => Promise.reject(new Error("queue")) } };
    const out = await runDeleteAll(r.deps, { resetPreferences: true });
    expect(out.failed).toContain("session_ending");
    expect(out.canRevokeHost).toBe(true);
    expect(r.log).toContain("alarm.clear:fb.tick");
    expect(r.local.keys()).toEqual([]);
  });

  it("failing ports are listed and the storage steps still run", async () => {
    const r = await rig({
      deletePorts: {
        contextMenus: { removeAll: () => Promise.reject(new Error("menus")) },
        teardown: {
          removeOverlays: () => Promise.reject(new Error("overlay")),
          closeOffscreen: () => Promise.reject(new Error("offscreen")),
        },
        permissions: { hasHostPermission: () => Promise.reject(new Error("perm")) },
      },
    });
    r.ports.broken = true;
    const out = await runDeleteAll(r.deps, { resetPreferences: true });
    // m10: one entry per step, even though clear_alarms and clear_notifications are
    // each attempted many times. The page shows this list to the user.
    expect(out.failed).toEqual([...new Set(out.failed)]);
    expect(new Set(out.failed)).toEqual(
      new Set([
        "clear_alarms",
        "clear_notifications",
        "clear_action",
        "clear_context_menus",
        "remove_overlay",
        "close_offscreen",
        "host_permission",
      ]),
    );
    expect(out.canRevokeHost).toBe(false);
    expect(r.local.keys()).toEqual([]);
    expect(await r.session.get("ui.snapshot")).toBeDefined();
  });

  it("a failing storage step is reported with its own name", async () => {
    const r = await rig();
    r.local.clear = () => Promise.reject(new Error("clear"));
    const out = await runDeleteAll(r.deps, { resetPreferences: true });
    expect(out.failed).toContain("local_clear");
  });
});
