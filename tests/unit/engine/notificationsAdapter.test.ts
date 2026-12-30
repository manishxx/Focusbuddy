// ALERT_SPEC §4.3 / §6 (D-082d): the one piece of real logic in
// `src/shell/adapters/chrome.ts` — deciding whether a notification was a delivery.
//
// The file is e2e-only by convention (it is otherwise argument mapping, and it is out of
// the coverage set for that reason), but a denied permission cannot be produced in
// headless Chrome, so §6 puts it on the owner's manual list. That leaves this adapter's
// own decision — deny → `failed` — with nothing automated behind it at all, and it is
// the decision that governs whether the one user who blocked notifications is ever told
// they are getting none. So it is tested here, through the global `chrome` the adapter
// calls, and nothing else in the file is.
import { afterEach, describe, expect, it, vi } from "vitest";

type Level = "granted" | "denied";

type Stub = {
  created: { id: string; title: string }[];
  level: Level | (() => Promise<Level>);
  createResult: string | (() => Promise<string>);
};

function installChrome(over: Partial<Stub> = {}): Stub {
  const stub: Stub = { created: [], level: "granted", createResult: "", ...over };
  const chrome = {
    runtime: { getURL: (p: string) => `chrome-extension://x/${p}` },
    notifications: {
      getPermissionLevel: () => (typeof stub.level === "function" ? stub.level() : Promise.resolve(stub.level)),
      create: (id: string, options: { title: string }) => {
        stub.created.push({ id, title: options.title });
        // Chrome resolves with the id it created **even when notifications are blocked**,
        // which is the whole reason the permission has to be read separately.
        if (typeof stub.createResult === "function") return stub.createResult();
        return Promise.resolve(stub.createResult === "" ? id : stub.createResult);
      },
      clear: () => Promise.resolve(true),
      getAll: () => Promise.resolve({}),
    },
  };
  vi.stubGlobal("chrome", chrome);
  return stub;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function adapter() {
  const mod = await import("../../../src/shell/adapters/chrome");
  return mod.chromeNotifications;
}

const content = { title: "Quick check-in", message: "Still on Write report?" };

describe("chromeNotifications.create and the notification permission", () => {
  it("creates the notification when the permission is granted", async () => {
    const stub = installChrome({ level: "granted" });
    await expect((await adapter()).create("fb.alert.s1", content)).resolves.toBeUndefined();
    expect(stub.created.map((c) => c.id)).toEqual(["fb.alert.s1"]);
  });

  it("a denied permission is a failed delivery, and Chrome is not asked at all", async () => {
    // The defect: `create` resolved with an id, so a blocked notification was recorded as
    // `shown` with `deliveredVia` claiming the `"notification"` channel, and the
    // `notifications_unavailable` notice never reached the one user who needed it.
    const stub = installChrome({ level: "denied" });
    await expect((await adapter()).create("fb.alert.s1", content)).rejects.toThrow("E_NOTIFICATION_DENIED");
    // Not created: an id in `getAll()` that stands for nothing on screen would also make
    // `exists()` and `listIds()` lie to startup reconciliation.
    expect(stub.created).toEqual([]);
  });

  it("a permission level that cannot be read is treated as granted", async () => {
    // A read failure must not become silence: the question is "may we interrupt", and
    // refusing to deliver because the answer was unreadable is the failure this day
    // exists to prevent.
    const stub = installChrome({ level: () => Promise.reject(new Error("no api")) });
    await expect((await adapter()).create("fb.alert.s1", content)).resolves.toBeUndefined();
    expect(stub.created.map((c) => c.id)).toEqual(["fb.alert.s1"]);
  });

  it("a create that resolves with no id is still a failed delivery", async () => {
    // The check that was already there, kept honest beside the new one.
    const stub = installChrome({ level: "granted", createResult: () => Promise.resolve("") });
    await expect((await adapter()).create("fb.alert.s1", content)).rejects.toThrow("E_NOTIFICATION_NOT_SHOWN");
    expect(stub.created).toHaveLength(1);
  });
});
