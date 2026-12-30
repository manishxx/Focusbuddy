// Day 15 e2e, real Chrome: the intervention policy (ALERT_SPEC v1.2 §7) end to end.
//
// Three real sessions in one Chrome, one profile, the real clock. What each proves, and
// what a BROKEN product would do instead:
//
//   R  §4.4 / D-080 — a check-in that was really ATTEMPTED and whose worker then died is
//      settled as a delivery: the record is written, every counter moves, the cooldown is
//      spent, and the notification is never re-shown. The harness holds the
//      `notifications.create` call open to widen the real window between the engine's
//      `stampAttempt` and the `confirm` it queues but cannot await (D-062), and kills the
//      worker inside it.
//      Broken, and this is not hypothetical — it is what the FIRST version of this file
//      asserted and passed: dropping an attempted survivor uncounted leaves
//      `lastDeliveredAt` unset and `sessionCount`, `deliveredAt` and `repeatsByEpisode`
//      all empty, so the next tick decides a fresh check-in and the user who really saw
//      the first notification is interrupted again ~30 s later, inside a ten-minute
//      cooldown, with every fatigue limit back at zero and no trace of either
//      interruption. v1.1 reasoned only about not re-showing the survivor and never asked
//      what dropping it does to §5; the e2e written to prove the restart rule was running
//      the double-interruption sequence and calling the second delivery its pass
//      condition. A test can assert the wrong thing confidently.
//      Also broken: re-SHOWING the survivor (a stale check-in for a drift that may be long
//      over), or claiming `"notification"` in its record, which nobody can know (D-082a).
//      AC-04 rides on the same session: one check-in, carrying the task name, with the
//      badge and the panel moving, and nothing more for five ticks afterwards.
//   C  AC-06 — over a real sequence, not the policy called in a loop: one delivery, then
//      silence across the whole cooldown, then silence even after the cooldown expired
//      because the caps are at 1, then — with nothing changed but a preferences write —
//      a second delivery on the next tick. Broken: no cooldown means a second check-in
//      within a minute; no caps means a second check-in the moment the cooldown expires;
//      a dead tick loop means the control delivery never arrives either, which is why
//      the control is part of the same sequence.
//   M  FR-I11 / §2.1 — a muted session delivers nothing while DRIFTED, and delivers on
//      the next tick once the mute is lifted, with nothing else changed. Broken: a
//      product that checks caps before the user's own choice, or forgets `mutedUntil`
//      across ticks, interrupts a user who asked for quiet. Session M also carries the
//      two check-in responses, because its check-in is the only one in this run that was
//      decided, delivered and counted inside one live worker.
//
// Also here, because §7 asks for them and they are cheap beside what is already running:
//   * D-067 / D-072 — the ladder notice reaches the PANEL in a Strict session, and no such
//     notice appears in the Gentle one. Which sentence a Strict session gets is D-098's:
//     on this profile it is `overlay_disabled`, the gap the user can act on (D-102).
//     Broken (the shape the notice was written to catch): a Strict user whose ladder stops
//     at level 1 is never told, which is the invisible under-service §0 forbids.
//   * FR-I5 — the check-in notification is created with the buttons this build offers and
//     the real `chrome.notifications.onButtonClicked` listener in `sw.ts` is run for each
//     of them. "Back to task" records the response and focuses the last relevant tab
//     (FR-R2); "This is relevant" is refused as `not_implemented` and records nothing.
//     **D-078 rules that second button off the notification, and the ruling is not in
//     `src/` on this build** — `shell/engine/alerts.ts:41` still maps both keys and
//     `dist/sw.js` still carries the second title — so the assertion here states what the
//     product really does, and narrows the day the ruling lands. See the check's comment.
//   * AC-08 (PARTIAL, named as such) — a break delivers no check-in and the break-over
//     prompt still arrives.
//   * The PRIVACY SWEEP, over the two data surfaces this day added and nothing has swept
//     before: the stored `InterventionRecord` and the words of a check-in notification.
//     No page title, URL, path or port anywhere the product stores; the visited hosts only
//     in the fields DATA_MODEL designates for them. Broken: a record or a notification
//     that names the page the user drifted to, which is the one thing AC-16 promises it
//     will never do.
//
// WHAT IS NOT COVERED, and why (never counted as a pass; see `summary.skips`):
//   * A real OS-level click on a notification button. Chrome exposes no way to click one.
//     The listener is run instead through `chrome.notifications.onButtonClicked.dispatch`
//     inside the worker — the real registered listener, the real responder, the real
//     commands; only the click itself is synthesized. Reported honestly as that.
//   * ANSWERING a check-in that was settled by a restart. `sw.ts`'s button listener reads
//     the intervention from the engine's in-memory `lastIntervention`, and the panel reads
//     it from `session.checkIn`, which `readCheckIn` deliberately cannot restore. So a
//     settled survivor can be navigated away from — session R drives that fallback — but
//     not answered on the record. Both halves are asserted where they happen; the two
//     response routes are driven in session M, on a check-in that lived and died inside
//     one worker.
//   * `Alt+Shift+M`: `chrome.commands` has no programmatic trigger. It is an owner check
//     (tests/manual/OWNER_CHECKS.md). `mute.set` through the router is covered here.
//   * Levels 2 and 3 are decided but never delivered on this build, so what a user would
//     see at those levels cannot be asserted (ALERT_SPEC §6). The CLAMP is visible only
//     through its consequence — the level-1 repeat copy on a Strict repeat — because no
//     decision, and no `clampedFrom`, is persisted anywhere.
//   * WHY a check-in was held back. `decideAlert` names every silence (§1.2), but nothing
//     writes that reason to storage, a diag or the snapshot, so from outside the product
//     `cooldown`, `session_cap` and `hourly_cap` are indistinguishable. Session C
//     attributes its silence by ELIMINATION — the other limits are each shown not to
//     bind — and says so in the check's own name. Recorded as a finding, not a defect.
//
// NO TIME STUBBING INSIDE THE EXTENSION. The engine reads `systemClock`, the reducer's
// elapsed-time guards and the cooldown arithmetic stay honest. The run is made short by
// writing preferences to their legal floors before each session and reading them back
// through `prefs.get`, so a rejected write fails the run instead of silently leaving the
// defaults in place: `driftThresholdSec` 60 (floor), `cooldownMin.strict` 3 (floor, and
// the reason session C is Strict — `src/core/policy/alert.ts` enforces that floor itself
// and no preference can go under it).
//
// TWO HARNESS PATCHES, both at the platform boundary, both reported:
//   1. `chrome.idle` answers `idle` in headless Chrome (the measured fact in
//      `tests/e2e/attention.mjs`), and DRIFT_SPEC §2 / D-006 pause the drift accumulator
//      for any attention other than ACTIVE_INPUT, so no drift could be driven at all. The
//      ACTIVE_INPUT signal is therefore supplied by the harness (D-063) on BOTH paths the
//      shell reads it from: `queryState` is patched to answer `active`, and
//      `onStateChanged` — which `sw.ts` turns straight into an `idle` input — is
//      dispatched with `active` on a 15-second interval for the length of the run. The
//      query patch alone is not enough, and this is a measured fact too, not caution:
//      headless Chrome fires one real `idle` transition early in the browser's life, and
//      a worker restart re-reads the real signal at Startup before any patch can go back
//      on. The first run of this suite lost a whole session to those two, with every
//      alert check failing underneath a paused accumulator. What Chrome really answers is
//      reported as `realIdleState` and `idleSignal.realStates`, and attention is asserted
//      to be ACTIVE_INPUT at each drift checkpoint, so a signal that stopped being
//      supplied fails the run instead of quietly measuring nothing.
//   2. `chrome.notifications.create` is WRAPPED — called through, never replaced — to
//      record what was really passed to Chrome, because `chrome.notifications.getAll()`
//      answers `{id: true}` and carries no content (probed in this browser). That wrapper
//      is the only way to assert that a check-in's words contain the task name and that
//      its two buttons are there. For session R, and ONLY while §4.4's window is being
//      opened, the wrapper also holds the `fb.alert.*` create unresolved: that is what
//      widens the real window between `stampAttempt` — which persists `pending.attemptedAt`
//      immediately before Chrome is asked (D-080) — and the `confirm` the engine queues
//      but must not await (D-062), so a real `stopAllWorkers` can land inside it. The
//      reducer, the stamp, the persist order, the startup settle and the restart are all
//      real; the wrapper is uninstalled by the restart itself and re-installed afterwards
//      without the hold.
//
// Nothing in `src/` learns about the harness. No new runtime dependency. Pages come from
// a local HTTP server on 127.0.0.1 with `*.localhost` hosts, which Chrome resolves to
// loopback itself, so nothing leaves the machine. The two page titles and the sentence are
// Day 14's, whose classifier verdicts were probed then and are re-asserted here.
//
// Builds nothing itself: run `npm run build` first.
// Usage: node tests/e2e/alerts.mjs   Env: CHROME_PATH (default: local Google Chrome)
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const root = fileURLToPath(new URL("../../", import.meta.url));
const dist = join(root, "dist");
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bank = JSON.parse(readFileSync(join(root, "src/core/messages/messages.json"), "utf8")).messages;

const summary = {
  ok: false,
  chrome: null,
  extensionId: null,
  realIdleState: null,
  idleSignal: null,
  notificationButtons: null,
  steps: {},
  checks: [],
  skips: [],
  errors: [],
  notes: [],
};
const fail = (msg) => summary.errors.push(msg);
const note = (msg) => summary.notes.push(msg);
const check = (name, pass, detail) => {
  summary.checks.push({ name, pass: !!pass, ...(detail !== undefined && { detail }) });
  if (!pass) fail(`check failed: ${name}`);
};
/** Something that cannot be driven here: reported, never counted as a pass. */
const skip = (name, reason) => {
  summary.skips.push({ name, reason });
};
const done = () => {
  const passed = summary.checks.filter((c) => c.pass).length;
  summary.ok = summary.errors.length === 0 && summary.checks.length > 0 && passed === summary.checks.length;
  console.log(JSON.stringify(summary, null, 2));
  for (const n of summary.notes) console.log(`note: ${n}`);
  for (const s of summary.skips) console.log(`SKIPPED: ${s.name} — ${s.reason}`);
  for (const c of summary.checks.filter((x) => !x.pass)) console.log(`FAILED: ${c.name}`);
  console.log(`checks: ${passed}/${summary.checks.length}, skips: ${summary.skips.length}`);
  process.exit(summary.ok ? 0 : 1);
};

if (!existsSync(join(dist, "manifest.json"))) {
  fail("dist/manifest.json missing; run npm run build first");
  done();
}
if (!existsSync(CHROME)) {
  fail(`Chrome not found at ${CHROME} (set CHROME_PATH)`);
  done();
}

// ---- the pages ------------------------------------------------------------------
// Day 14's sentence and titles: `study.localhost` is RELEVANT / allowed_host (step 5 of
// the classifier) and `shop.localhost` shares no word with the task's vocabulary, so it
// is LIKELY_IRRELEVANT / not_allowed_no_match (step 9). Both verdicts are asserted below
// rather than assumed — a classifier change that made the "irrelevant" page relevant
// would otherwise turn this whole suite into a run that proves nothing.
const SENTENCE = "finish my linear algebra problem set in 45 minutes using khanacademy.org";
const RELEVANT_HOST = "study.localhost";
const IRRELEVANT_HOST = "shop.localhost";
const TITLES = {
  relevant: "Linear algebra problem set, chapter three",
  irrelevant: "Best gaming chairs 2026 deals",
};

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const title = (url.searchParams.get("t") ?? "Untitled test page").replace(/[<&]/g, "");
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(
    `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>t</h1></body></html>`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const PORT = server.address().port;
const pageUrl = (host, title) => `http://${host}:${PORT}/page?t=${encodeURIComponent(title)}`;

const profile = mkdtempSync(join(tmpdir(), "fb-alerts-"));
let browser;
let pinTimer;
try {
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    userDataDir: profile,
    enableExtensions: true,
    protocolTimeout: 120_000,
    args: ["--no-first-run", "--no-default-browser-check"],
  });
  summary.chrome = await browser.version();
  const extId = await browser.installExtension(dist);
  const origin = `chrome-extension://${extId}/`;
  summary.extensionId = extId;
  const isSw = (t) => t.type() === "service_worker" && t.url() === `${origin}sw.js`;

  /** Evaluates `fn` inside the service worker through a short-lived CDP session. */
  const swEval = async (fn, arg) => {
    const target = await browser.waitForTarget(isSw, { timeout: 15_000 });
    const session = await target.createCDPSession();
    try {
      const { result, exceptionDetails } = await session.send("Runtime.evaluate", {
        expression: `(${fn.toString()})(${JSON.stringify(arg ?? null)})`,
        awaitPromise: true,
        returnByValue: true,
      });
      if (exceptionDetails) throw new Error(`SW evaluate failed: ${exceptionDetails.text}`);
      return result.value;
    } finally {
      await session.detach().catch(() => undefined);
    }
  };
  // The extension API bindings are installed when the worker begins executing, which is
  // after its target exists, so every swEval below would otherwise race it.
  const swReady = await (async () => {
    for (let i = 0; i < 50; i++) {
      const ok = await swEval(
        () => typeof chrome !== "undefined" && typeof chrome.idle === "object" && typeof chrome.action === "object",
      ).catch(() => false);
      if (ok === true) return true;
      await sleep(200);
    }
    return false;
  })();
  check("the service worker's chrome bindings came up", swReady === true);

  // ---- patch 1: the attention signal (see the header) ----
  /**
   * Supplies the ACTIVE_INPUT platform signal, on BOTH of the paths `src/shell` reads it
   * from — and keeps supplying it:
   *
   *   * `chrome.idle.queryState`, which `chromeSignals.read` calls at Startup and at
   *     `session.start` (D-035), is patched to answer `active`.
   *   * `chrome.idle.onStateChanged`, which `sw.ts` turns straight into an `idle` input,
   *     is **dispatched** with `active`. Patching the query alone is not enough: Chrome
   *     fires a real `idle` transition of its own early in a headless browser's life, and
   *     a worker restart re-reads the real signal at Startup before any patch can go back
   *     on. The first run of this suite lost a whole session to exactly that, with the
   *     drift accumulator paused by D-006 and every alert check failing underneath it.
   *     A dispatch is the real registered listener being run with a real-shaped payload —
   *     the same mechanism used for the notification buttons below.
   *
   * Called on an interval for the length of the run, so a late platform transition cannot
   * silently stall a measurement, and again right after the worker restart. The patch
   * lives in the worker's memory, so a restart drops it; the ACTIVE_INPUT assertion at
   * every drift checkpoint is what makes a failure to re-supply it fail the run.
   */
  const idleSignal = { dispatchAvailable: null, pins: 0, failures: 0, realStates: [] };
  summary.idleSignal = idleSignal;
  const pinActive = async () => {
    const r = await swEval(async () => {
      if (globalThis.__fbRealIdle === undefined) globalThis.__fbRealIdle = chrome.idle.queryState.bind(chrome.idle);
      const reported = await globalThis.__fbRealIdle(60).catch(() => "unavailable");
      chrome.idle.queryState = () => Promise.resolve("active");
      const ev = chrome.idle.onStateChanged;
      const canDispatch = typeof ev.dispatch === "function";
      if (canDispatch) ev.dispatch("active");
      return { reported, queryPatched: (await chrome.idle.queryState(60)) === "active", canDispatch };
    }).catch((e) => ({ error: String(e?.message ?? e) }));
    if (r?.queryPatched === true) idleSignal.pins += 1;
    else idleSignal.failures += 1;
    if (typeof r?.canDispatch === "boolean") idleSignal.dispatchAvailable = r.canDispatch;
    if (typeof r?.reported === "string" && !idleSignal.realStates.includes(r.reported))
      idleSignal.realStates.push(r.reported);
    return r;
  };
  let pinning = false;
  pinTimer = setInterval(() => {
    if (pinning) void pinActive();
  }, 15_000);

  // ---- patch 2: the notification spy (see the header) ----
  const CREATE_LOG_KEY = "__fb_e2e_creates";
  /**
   * Wraps `chrome.notifications.create` so the content Chrome was really given is
   * recorded, and — when `hold` is true — holds `fb.alert.*` unresolved to widen §4.4's
   * window. The log lives in `chrome.storage.session`, which survives a worker restart
   * (`sw.ts` keeps `diag.boot` there for the same reason); the wrapper itself does not,
   * so it is re-installed after every restart and the gap is accounted for below.
   */
  const installCreateSpy = (hold) =>
    swEval(async (holdAlerts) => {
      if (globalThis.__fbRealCreate === undefined)
        globalThis.__fbRealCreate = chrome.notifications.create.bind(chrome.notifications);
      const real = globalThis.__fbRealCreate;
      const KEY = "__fb_e2e_creates";
      chrome.notifications.create = async (id, options) => {
        const created = await real(id, options);
        const entry = {
          id,
          title: options?.title ?? null,
          message: options?.message ?? null,
          buttons: (options?.buttons ?? []).map((b) => b.title),
          requireInteraction: options?.requireInteraction === true,
          priority: options?.priority ?? null,
          at: Date.now(),
        };
        const got = await chrome.storage.session.get(KEY);
        await chrome.storage.session.set({ [KEY]: [...(got[KEY] ?? []), entry] });
        if (holdAlerts === true && typeof id === "string" && id.startsWith("fb.alert.")) {
          // Never resolves. The effect that awaits it is inside the engine's serial
          // queue, so the queue stops here — which is exactly the state §4.4 describes:
          // `pending` persisted, the `confirm` input not yet queued.
          await new Promise(() => {});
        }
        return created;
      };
      return { wrapped: chrome.notifications.create !== real, holdAlerts: holdAlerts === true };
    }, hold);

  // ---- the panel: the only surface the "user" touches ----
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e?.message ?? e)));
  await page.goto(origin + "sidepanel.html", { waitUntil: "load", timeout: 15_000 });

  let seq = 0;
  const SEND_TIMEOUT_MS = 20_000;
  const timedOutCommands = [];
  /**
   * A real envelope from a real `sidepanel.html` sender, so §2 sender validation and §1
   * envelope validation run. The race is in the PAGE: a command the worker never answers
   * becomes a named `harness_timeout` at the step that sent it, instead of killing the
   * run later with a protocol timeout that says nothing about which command it was.
   */
  const send = async (type, payload) => {
    const reply = await page.evaluate(
      async ([m, ms]) => {
        let timer;
        const timeout = new Promise((resolve) => {
          timer = setTimeout(() => resolve({ id: m.id, ok: false, error: "harness_timeout" }), ms);
        });
        try {
          return await Promise.race([chrome.runtime.sendMessage(m), timeout]);
        } catch (e) {
          return { id: m.id, ok: false, error: "harness_threw", detail: String(e?.message ?? e) };
        } finally {
          clearTimeout(timer);
        }
      },
      [{ v: 1, id: `e2e-alerts-${++seq}`, type, payload }, SEND_TIMEOUT_MS],
    );
    if (reply?.error === "harness_timeout" || reply?.error === "harness_threw") timedOutCommands.push({ type, reply });
    return reply;
  };

  const readStores = () =>
    page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const finish = async (idb) =>
            resolve({
              ...idb,
              local: await chrome.storage.local.get(null),
              sessionArea: await chrome.storage.session.get(null),
            });
          const empty = { segments: [], sessions: [], interventions: [] };
          const req = indexedDB.open("fb");
          req.onerror = () => reject(new Error("idb open failed"));
          req.onsuccess = () => {
            const db = req.result;
            const want = ["sessions", "segments", "interventions"];
            if (!want.every((s) => [...db.objectStoreNames].includes(s))) {
              db.close();
              void finish(empty);
              return;
            }
            const tx = db.transaction(want, "readonly");
            const segments = tx.objectStore("segments").getAll();
            const sessions = tx.objectStore("sessions").getAll();
            const interventions = tx.objectStore("interventions").getAll();
            tx.oncomplete = () => {
              db.close();
              void finish({
                segments: segments.result,
                sessions: sessions.result,
                interventions: interventions.result,
              });
            };
            tx.onerror = () => reject(new Error("idb tx failed"));
          };
        }),
    );
  const snapshotOf = () => page.evaluate(async () => (await chrome.storage.session.get("ui.snapshot"))["ui.snapshot"]);
  const activeState = () =>
    page.evaluate(async () => (await chrome.storage.local.get("session.active"))["session.active"]);
  const interventionsOf = async (sessionId) =>
    (await readStores()).interventions.filter((r) => r.sessionId === sessionId);
  const creates = () => page.evaluate(async (k) => (await chrome.storage.session.get(k))[k] ?? [], CREATE_LOG_KEY);
  /** The badge, the tooltip and the notification set, read in the worker. */
  const chromeState = () =>
    swEval(async () => ({
      badge: await chrome.action.getBadgeText({}),
      title: await chrome.action.getTitle({}),
      notifications: Object.keys(await chrome.notifications.getAll()),
      alarms: (await chrome.alarms.getAll()).map((a) => a.name).sort(),
    }));

  /** What the panel actually DRAWS, from its rendered DOM. */
  const panel = () =>
    page.evaluate(() => {
      const text = (el) => (el === null ? null : (el.textContent ?? ""));
      return {
        h1: text(document.querySelector("h1")),
        task: text(document.querySelector(".fb-task")),
        statusVisible: text(document.querySelector("p.fb-status span:not(.fb-status-icon)")),
        live: text(document.querySelector("span.fb-visually-hidden[role=status]")),
        muted: [...document.querySelectorAll("p.fb-muted")].map((p) => p.textContent ?? ""),
        notices: [...document.querySelectorAll("p.fb-notice")].map((p) => p.textContent ?? ""),
        // `NotYet` (parts.tsx) renders a real `button.fb-btn` with `aria-disabled="true"`
        // and a preventDefault handler — not the `disabled` attribute — so "shown" and
        // "shown as not available" have to be told apart here, not by presence alone.
        buttons: [...document.querySelectorAll("button.fb-btn")].map((b) => ({
          label: (b.textContent ?? "").trim(),
          off: b.getAttribute("aria-disabled") === "true" || b.disabled === true,
        })),
      };
    });
  const liveButtons = (p) => p.buttons.filter((b) => !b.off).map((b) => b.label);
  const offButtons = (p) => p.buttons.filter((b) => b.off).map((b) => b.label);
  /** Clicks a panel button by its visible words — the user's own route into the engine. */
  const clickPanel = (label) =>
    page.evaluate((want) => {
      const btn = [...document.querySelectorAll("button.fb-btn")].find(
        (b) => (b.textContent ?? "").trim() === want && b.getAttribute("aria-disabled") !== "true" && !b.disabled,
      );
      if (btn === undefined) return { clicked: false, found: false };
      btn.click();
      return { clicked: true, found: true };
    }, label);

  const openWindow = (url) => page.evaluate((u) => chrome.windows.create({ url: u, focused: true }), url);
  const closeWindow = (id) => page.evaluate((w) => chrome.windows.remove(w).catch(() => undefined), id);
  const createTab = (windowId, url) =>
    page.evaluate(([w, u]) => chrome.tabs.create({ windowId: w, url: u, active: true }), [windowId, url]);
  const activeTabIn = (windowId) =>
    page.evaluate(async (w) => (await chrome.tabs.query({ windowId: w, active: true }))[0]?.id ?? null, windowId);
  /** Bring one tab to the front, so a re-focus by the product is a real move and not a no-op. */
  const focusTab = (tabId) => page.evaluate((t) => chrome.tabs.update(t, { active: true }).then(() => true), tabId);
  /** Resolution is coalesced (150 ms) and rate limited (1 s); give it room. */
  const settle = () => sleep(2_000);

  const waitFor = async (read, predicate, timeoutMs, everyMs = 2_000) => {
    const t0 = Date.now();
    for (;;) {
      const value = await read();
      if (predicate(value)) return { ok: true, waitedMs: Date.now() - t0, value };
      if (Date.now() - t0 >= timeoutMs) return { ok: false, waitedMs: Date.now() - t0, value };
      await sleep(everyMs);
    }
  };
  const waitForSnapshot = (predicate, timeoutMs, everyMs) => waitFor(snapshotOf, predicate, timeoutMs, everyMs);
  const waitForState = (predicate, timeoutMs, everyMs) => waitFor(activeState, predicate, timeoutMs, everyMs);

  /**
   * A direct preferences write, read back through `prefs.get`: a rejected write fails the
   * run here rather than silently leaving a default in place for the timings below.
   *
   * The record is written WHOLE — `prefs.get` answers with the full parsed `Preferences`
   * and the patch is merged onto that. A partial write works too, because
   * `parsePreferences` is lenient and fills what is missing with defaults, but it makes
   * the next boot raise the `prefs_reset` notice; that notice would then sit in the very
   * snapshot session C's D-067 check reads, and a notice nobody can account for is worth
   * no less here than a check nobody can account for. With the whole record written, a
   * `prefs_reset` after the restart means the harness wrote something the validator
   * refused — which is asserted, below.
   */
  const writePrefs = async (patch, label) => {
    const current = await send("prefs.get", {});
    const base = current?.data?.prefs;
    if (base === undefined) throw new Error(`prefs.get did not answer before the "${label}" write`);
    await page.evaluate(async (next) => chrome.storage.local.set({ prefs: next }), { ...base, ...patch });
    const reply = await send("prefs.get", {});
    const prefs = reply?.data?.prefs;
    const matches = Object.entries(patch).every(([k, v]) => JSON.stringify(prefs?.[k]) === JSON.stringify(v));
    summary.steps[`prefs:${label}`] = {
      wrote: patch,
      readBack: Object.fromEntries(Object.keys(patch).map((k) => [k, prefs?.[k]])),
      privateNotifications: prefs?.privateNotifications,
      quietHours: prefs?.quietHours ?? null,
    };
    check(
      `prefs (${label}): prefs.get reads every written value back — a rejected write fails here, not later`,
      matches === true,
      summary.steps[`prefs:${label}`],
    );
    if (!matches) throw new Error(`preferences for ${label} were not accepted; the timings below would be fiction`);
    return prefs;
  };

  /** Stops every worker, proves it was gone, and wakes ours with a panel command. */
  const pageCdp = await page.createCDPSession();
  await pageCdp.send("ServiceWorker.enable");
  const readBoot = () => page.evaluate(async () => (await chrome.storage.session.get("diag.boot"))["diag.boot"]);
  const restartSw = async () => {
    const before = await readBoot();
    const stopAt = Date.now();
    pinning = false; // nothing of the harness's own may touch the worker while it is down
    await pageCdp.send("ServiceWorker.stopAllWorkers");
    await sleep(500);
    const targetsAfterStop = browser.targets().filter(isSw).length;
    await sleep(2_500);
    const wake = await send("prefs.get", {});
    const after = await readBoot();
    // Startup has just re-read the REAL idle signal, and the patch died with the old
    // worker, so the signal goes back on before anything is measured.
    const repinned = await pinActive();
    pinning = true;
    return {
      repinned: repinned?.queryPatched === true,
      targetsAfterStop,
      wokeOk: wake?.ok === true,
      boot: { before, after, stopAt },
      realRestart:
        Number.isInteger(before?.seq) && after?.seq > before.seq && after?.at > stopAt && targetsAfterStop === 0,
    };
  };

  // ---- the two patches go on only once sw.ts has really run ----
  // A worker target exists from the moment the extension is installed, but its script has
  // not necessarily evaluated, and a scope patched before it does is not the scope the
  // extension ends up running in. `diag.boot` is written at the top level of `sw.ts` on
  // every evaluation (boot.ts), so a boot marker is the proof that the worker this
  // harness is patching is the worker the product is living in. The first run of this
  // suite patched too early and spent five minutes measuring a session whose drift
  // accumulator was paused the whole time.
  const woke = await send("prefs.get", {});
  const boot0 = await readBoot();
  check(
    "sw.ts has really evaluated before anything is patched into its worker",
    woke?.ok === true && Number.isInteger(boot0?.seq) && boot0.seq >= 1,
    { woke: woke?.ok, boot: boot0 },
  );
  const firstPin = await pinActive();
  pinning = true;
  summary.realIdleState = firstPin?.reported ?? null;
  check(
    "the harness can supply the ACTIVE_INPUT platform signal the drift rule needs, on both paths the shell reads it from",
    firstPin?.queryPatched === true && firstPin?.canDispatch === true,
    firstPin,
  );
  if (firstPin?.reported !== "active") {
    note(
      `chrome.idle.queryState really answered "${firstPin?.reported}" in this browser, so attention would have ` +
        "been IDLE for the whole run and DRIFT_SPEC §2 / D-006 would have paused the accumulator. The harness " +
        "supplies that one platform signal (D-063, extended to the onStateChanged path — see the header); the " +
        "clock, the classifier, the reducer, the drift arithmetic and the cooldown arithmetic are all real.",
    );
  }
  const spy0 = await installCreateSpy(false);
  check("the harness can record what Chrome is really asked to show", spy0?.wrapped === true, spy0);

  const parsed = await send("parse.intent", { text: SENTENCE });
  const draft = parsed?.data?.draft;
  check(
    "the session is built from a real parse of a real sentence",
    parsed?.ok === true && typeof draft?.taskLabel === "string" && draft.taskLabel.length > 0,
    { ok: parsed?.ok, taskLabel: draft?.taskLabel, plannedMin: draft?.plannedMin },
  );
  if (typeof draft?.taskLabel !== "string") throw new Error("no draft: nothing below can run");
  // PARSER_SPEC §5.1 accepts a bare domain only when its last label is a known TLD, so no
  // sentence can put a `*.localhost` host on the allowlist, and `*.localhost` is the only
  // kind of host this harness can serve. Everything else in the draft is the parser's own.
  const draftFor = (mode) => ({ ...draft, allowedHosts: [...(draft.allowedHosts ?? []), RELEVANT_HOST], mode });
  const TASK = draft.taskLabel;

  /**
   * One session's drive to DRIFTED: a real window, the real relevant page first (the
   * product's central flow), then a real tab switch to the irrelevant one.
   */
  const driveToDrifted = async (label, driftMs) => {
    const win = await openWindow(pageUrl(RELEVANT_HOST, TITLES.relevant));
    const relevantTab = win?.tabs?.[0]?.id;
    await settle();
    // Supplied again right before it is measured: Chrome's own idle transition can land
    // between the interval's pins, and in run 1 and run 2 of this suite it landed inside
    // session R's first seconds both times.
    await pinActive();
    await sleep(1_500);
    const onTask = await snapshotOf();
    check(
      `${label}: the session starts on_task on the relevant page, with attention ACTIVE_INPUT`,
      onTask?.session?.status === "on_task" && onTask?.session?.attention === "ACTIVE_INPUT",
      { status: onTask?.session?.status, attention: onTask?.session?.attention },
    );
    const irrelevantTab = await createTab(win.id, pageUrl(IRRELEVANT_HOST, TITLES.irrelevant));
    const pending = await waitForSnapshot((s) => s?.session?.status === "drift_pending", 20_000, 1_000);
    check(
      `${label}: attention is ACTIVE_INPUT at DRIFT_PENDING, so the accumulator can count`,
      pending.ok === true && pending.value?.session?.attention === "ACTIVE_INPUT",
      { reached: pending.ok, afterMs: pending.waitedMs, attention: pending.value?.session?.attention },
    );
    const drifted = await waitForSnapshot((s) => s?.session?.status === "drifted", driftMs + 120_000, 2_000);
    const st = await activeState();
    const rows = (await readStores()).segments
      .filter((s) => s.sessionId === st?.session?.id)
      .sort((a, b) => a.seq - b.seq);
    const newest = rows[rows.length - 1];
    check(
      `${label}: the page the drift is about really is LIKELY_IRRELEVANT to the classifier`,
      newest?.host === IRRELEVANT_HOST && newest?.class === "LIKELY_IRRELEVANT",
      { host: newest?.host, class: newest?.class, reason: newest?.reason },
    );
    check(
      `${label}: DRIFTED is reached past the drift floor, with attention still ACTIVE_INPUT`,
      drifted.ok === true &&
        drifted.value?.session?.attention === "ACTIVE_INPUT" &&
        st?.drift?.phase === "DRIFTED" &&
        typeof st?.drift?.episodeId === "string" &&
        st?.drift?.accumulatedMs >= driftMs,
      {
        reached: drifted.ok,
        afterMs: drifted.waitedMs,
        attention: drifted.value?.session?.attention,
        drift: st?.drift,
      },
    );
    return { win, relevantTab, irrelevantTab, driftedAfterMs: drifted.waitedMs, episodeId: st?.drift?.episodeId };
  };

  const emptyPolicy = (p) =>
    p !== undefined &&
    p.sessionCount === 0 &&
    p.lastDeliveredAt === undefined &&
    (p.deliveredAt ?? []).length === 0 &&
    Object.keys(p.repeatsByEpisode ?? {}).length === 0;

  // ====================================================================== session R
  // §4.4 / D-080, then AC-04.
  const prefsR = await writePrefs(
    {
      driftThresholdSec: 60,
      cooldownMin: { gentle: 10, adaptive: 5, strict: 3 },
      maxPerHour: 6,
      maxPerSession: 12,
    },
    "session R, gentle",
  );
  // The copy assertions below read the non-generic bank strings, so the privacy switch
  // that would replace them must be off, and quiet hours must not be downgrading the
  // level. Both are defaults; asserted rather than assumed.
  check(
    "session R: privateNotifications is off and quiet hours are unset, so the copy asserted below is the copy in force",
    prefsR?.privateNotifications === false && (prefsR?.quietHours ?? null) === null,
    { privateNotifications: prefsR?.privateNotifications, quietHours: prefsR?.quietHours ?? null },
  );
  const DRIFT_MS = prefsR.driftThresholdSec * 1_000;

  await pinActive();
  const startedR = await send("session.start", { draft: draftFor("gentle") });
  const sessionR = startedR?.data?.sessionId;
  check(
    "session R: a Gentle session starts from the panel",
    startedR?.ok === true && typeof sessionR === "string",
    startedR,
  );
  if (typeof sessionR !== "string") throw new Error("session R did not start");
  await settle();
  const noticesGentle = await snapshotOf();
  const panelGentle = await panel();
  summary.steps.gentleNotices = {
    snapshot: noticesGentle?.notices ?? [],
    panel: panelGentle.notices,
  };
  check(
    "D-067: a GENTLE session raises no alert_channel_unavailable notice, in the snapshot or the panel (the other half of session C)",
    !(noticesGentle?.notices ?? []).some((n) => n.code === "alert_channel_unavailable") &&
      !panelGentle.notices.includes(bank["notice.alert_channel_unavailable"]),
    summary.steps.gentleNotices,
  );

  // The hold goes on AFTER the session has started, so the start notification is created
  // normally and only the check-in is held.
  const spyHold = await installCreateSpy(true);
  check("session R: the §4.4 window can be held open", spyHold?.holdAlerts === true, spyHold);

  const driveR = await driveToDrifted("session R", DRIFT_MS);
  const alertIdR = `fb.alert.${sessionR}`;

  // ---- the window §4.4 is about: `pending` persisted, the confirm not yet queued ----
  const held = await waitForState((s) => s?.pending !== undefined, 90_000, 1_000);
  // `pending` is persisted BEFORE the effects run, so the notification and the spy's
  // record of it are a moment behind the state that is being polled for here.
  await sleep(2_000);
  const heldState = held.value;
  const heldChrome = await chromeState();
  const heldCreates = await creates();
  const heldAlert = heldCreates.filter((e) => e.id === alertIdR);
  summary.steps.pendingHeld = {
    waitedMs: held.waitedMs,
    pending: heldState?.pending,
    policy: heldState?.policy,
    badge: heldChrome?.badge,
    notifications: heldChrome?.notifications,
    created: heldAlert,
  };
  check(
    "§4.1: `pending` is persisted BEFORE the delivery settles — one intervention in flight and NOTHING counted",
    held.ok === true &&
      typeof heldState?.pending?.interventionId === "string" &&
      heldState.pending.episodeId === driveR.episodeId &&
      heldState.pending.level === 1 &&
      emptyPolicy(heldState?.policy),
    summary.steps.pendingHeld,
  );
  const interventionR1 = heldState?.pending?.interventionId;
  check(
    "session R: the notification Chrome was asked for really exists while the delivery is unsettled",
    (heldChrome?.notifications ?? []).includes(alertIdR) && heldAlert.length === 1,
    { notifications: heldChrome?.notifications, created: heldAlert.length },
  );
  // D-080's hinge. `stampAttempt` (shell/engine/engine.ts) writes `pending.attemptedAt`
  // durably, immediately BEFORE `notifications.create` — so the stamp is in storage while
  // this harness still has the create held open, and that is exactly the state a worker
  // killed here leaves behind. Without the stamp the survivor is indistinguishable from
  // one the effect never reached, and §4.4 would drop a real interruption uncounted.
  check(
    "§4.4 / D-080: the attempt is stamped DURABLY before Chrome is asked — `pending.attemptedAt` is in storage while the create is still in flight",
    typeof heldState?.pending?.attemptedAt === "number" &&
      heldState.pending.attemptedAt >= heldState.pending.createdAt &&
      heldState.pending.attemptedAt <= (heldAlert[0]?.at ?? 0),
    {
      createdAt: heldState?.pending?.createdAt,
      attemptedAt: heldState?.pending?.attemptedAt,
      createCalledAt: heldAlert[0]?.at,
    },
  );
  // AC-04's content, asserted on the first check-in this session really handed to Chrome.
  // It is asserted HERE and not after the restart because the post-restart delivery lands
  // within a few hundred milliseconds of the wake, racing the spy's re-install: run 2 of
  // this suite missed it, run 3 caught it. This create is observable every time.
  // `alertCopy` rotates `nudge.l1` on `policy.sessionCount`, which is 0 for every first
  // alert, and fills {task} from the session's own label. The exact sentence is asserted,
  // not merely that it contains the task, so a copy change is a decision someone has to
  // make here too.
  const expectedBody = bank["nudge.l1"][0].replace("{task}", TASK);
  check(
    "AC-04: the check-in carries the task name, in the words the bank gives for a first alert",
    heldAlert[0]?.title === bank["nudge.title"] &&
      heldAlert[0]?.message === expectedBody &&
      (heldAlert[0]?.message ?? "").includes(TASK),
    { got: heldAlert[0]?.message, expected: expectedBody, task: TASK },
  );
  // D-078: ONE button. "This is relevant" was offered on the build this suite first ran
  // against, and clicking it did nothing at all — `respond` answers `not_implemented`,
  // `sw.ts` discarded that answer, and a notification button has nowhere to show an error.
  // It comes off until `session.addRelevant` exists. This suite asserted two buttons for
  // one run after the ruling, because the ruling was recorded and never implemented; the
  // assertion was left honest and the gap reported rather than narrowed ahead of `src/`.
  // A broken product here offers a button it will not honour, which is what the panel's
  // own greyed-out action (asserted later) is the honest form of.
  check(
    "FR-I5 / D-078: it was created with exactly one check-in button, Back to task, and level 1 does not demand interaction",
    JSON.stringify(heldAlert[0]?.buttons) === JSON.stringify([bank["action.back"]]) &&
      heldAlert[0]?.requireInteraction === false,
    heldAlert[0],
  );
  check(
    "§4.3: the check-in badge is NOT set by a delivery that has not settled — it is still ON, not ?",
    heldChrome?.badge === "ON",
    { badge: heldChrome?.badge, title: heldChrome?.title },
  );
  check(
    "session R: no InterventionRecord is written before the delivery settles",
    (await interventionsOf(sessionR)).length === 0,
  );

  // The notification is cleared by the harness here, so that its REAPPEARANCE after the
  // restart would be a re-delivery and nothing else. `notifications.clear` is Chrome's own
  // API, called from the harness: the extension is not told, and the surviving `pending`
  // in storage is untouched.
  const clearedR = await swEval(async (id) => {
    const cleared = await chrome.notifications.clear(id);
    return { cleared, after: Object.keys(await chrome.notifications.getAll()) };
  }, alertIdR);
  check(
    "session R: the check-in notification is out of the way before the worker is killed",
    clearedR?.cleared === true && !(clearedR?.after ?? []).includes(alertIdR),
    clearedR,
  );

  // ---- the real restart, inside that window ----
  const restart = await restartSw();
  summary.steps.restart = restart;
  check(
    "session R: the service worker was really stopped and really came back (no targets, then a higher boot seq stamped after the stop)",
    restart.realRestart === true && restart.wokeOk === true,
    restart,
  );
  check("session R: the attention signal went back on after the restart", restart.repinned === true, restart);
  const spyAfter = await installCreateSpy(false);
  check("session R: the notification spy is back, without the hold", spyAfter?.holdAlerts === false, spyAfter);

  // ---- what the wake must do with the survivor (§4.4 v1.2, D-080) ----
  // The survivor carries `attemptedAt`: Chrome was asked, so a notification may well have
  // been on the user's screen, and startup settles it AS A DELIVERY — the record is
  // written, every counter moves, the cooldown is spent — while never re-showing it.
  //
  // The first version of this file asserted the opposite and passed: it watched the
  // product drop the survivor uncounted and then deliver a fresh check-in on the same
  // wake, and called that fresh delivery its AC-04 pass. That is D-080. A user who really
  // saw the first notification was interrupted again seconds later with every fatigue
  // limit back at zero, and the test written to prove the restart rule was running the
  // double-interruption sequence as its happy path.
  const delivered = await waitForState((s) => s?.policy?.sessionCount === 1, 150_000, 2_000);
  await settle(); // the counters are persisted before the badge, the snapshot and the panel follow
  const afterRestart = await activeState();
  const afterRestartChrome = await chromeState();
  const afterRestartSnap = await snapshotOf();
  const recordsAfterRestart = await interventionsOf(sessionR);
  summary.steps.afterRestart = {
    pending: afterRestart?.pending ?? null,
    policy: afterRestart?.policy,
    driftPhase: afterRestart?.drift?.phase,
    badge: afterRestartChrome?.badge,
    notifications: afterRestartChrome?.notifications,
    checkIn: afterRestartSnap?.session?.checkIn ?? null,
    interventionRecords: recordsAfterRestart.length,
  };
  check(
    "§4.4: the surviving `pending` is CLEARED by startup, and no second `pending` is left in its place",
    afterRestart !== undefined && afterRestart.pending === undefined,
    summary.steps.afterRestart.pending,
  );
  check(
    "§4.4 / D-080: the survivor is SETTLED, not replaced — exactly one InterventionRecord exists and its id is the survivor's own, not a fresh intervention's",
    recordsAfterRestart.length === 1 &&
      typeof interventionR1 === "string" &&
      recordsAfterRestart[0]?.id === interventionR1 &&
      recordsAfterRestart[0]?.episodeId === driveR.episodeId &&
      recordsAfterRestart[0]?.level === 1,
    { survivor: interventionR1, records: recordsAfterRestart },
  );
  check(
    "§4.4 / D-082a: the record claims only the channels that really carried it — `[badge, panel]`, with `notification` ABSENT, because all anyone can say is that Chrome was asked",
    JSON.stringify(recordsAfterRestart[0]?.deliveredVia) === JSON.stringify(["badge", "panel"]),
    recordsAfterRestart[0]?.deliveredVia,
  );
  check(
    "§4.4 / D-080: it COUNTED — one delivery, one `deliveredAt`, the episode's repeats at 1 — so the cooldown is spent and the next check-in must wait its turn",
    afterRestart?.policy?.sessionCount === 1 &&
      (afterRestart?.policy?.deliveredAt ?? []).length === 1 &&
      afterRestart?.policy?.repeatsByEpisode?.[driveR.episodeId] === 1 &&
      typeof afterRestart?.policy?.lastDeliveredAt === "number",
    { policy: afterRestart?.policy },
  );
  check(
    "§4.4 / D-080: the counters are dated to the ATTEMPT, not to the restart — a worker that was down for an hour must not start a fresh cooldown now",
    afterRestart?.policy?.lastDeliveredAt === heldState?.pending?.attemptedAt &&
      (afterRestart?.policy?.deliveredAt ?? [])[0] === heldState?.pending?.attemptedAt,
    {
      attemptedAt: heldState?.pending?.attemptedAt,
      lastDeliveredAt: afterRestart?.policy?.lastDeliveredAt,
      bootAfter: restart.boot?.after?.at,
    },
  );
  check(
    "§4.4: the survivor is never RE-SHOWN — the notification cleared before the kill does not come back, and the wake created no check-in notification of its own",
    !(afterRestartChrome?.notifications ?? []).includes(alertIdR) &&
      (await creates()).filter((e) => e.id === alertIdR).length === 1,
    {
      notifications: afterRestartChrome?.notifications,
      alertCreatesRecorded: (await creates()).filter((e) => e.id === alertIdR).length,
    },
  );
  check(
    "the preferences this run depends on are valid AS STORED: a real boot parsed them without resetting a field (no prefs_reset notice)",
    !(afterRestartSnap?.notices ?? []).some((n) => n.code === "prefs_reset"),
    afterRestartSnap?.notices ?? [],
  );
  check(
    "session R: the session itself survived the restart and is still DRIFTED, so what follows is the same episode",
    afterRestart?.session?.state === "ACTIVE" &&
      afterRestart?.drift?.phase === "DRIFTED" &&
      afterRestart?.drift?.episodeId === driveR.episodeId,
    { state: afterRestart?.session?.state, drift: afterRestart?.drift },
  );

  // ---- AC-04: what the settled check-in leaves the user looking at ----
  const deliveredState = afterRestart;
  const deliveredChrome = afterRestartChrome;
  const deliveredSnap = afterRestartSnap;
  const deliveredPanel = await panel();
  const recordsR = recordsAfterRestart;
  const alertCreatesAtDelivery = (await creates()).filter((e) => e.id === alertIdR).length;
  summary.steps.ac04 = {
    waitedMs: delivered.waitedMs,
    policy: deliveredState?.policy,
    badge: deliveredChrome?.badge,
    title: deliveredChrome?.title,
    notifications: deliveredChrome?.notifications,
    checkIn: deliveredSnap?.session?.checkIn ?? null,
    alertNotificationsCreatedSoFar: alertCreatesAtDelivery,
    records: recordsR.map((r) => ({ id: r.id, level: r.level, deliveredVia: r.deliveredVia, response: r.response })),
    panelMuted: deliveredPanel.muted,
    panelButtonsLive: liveButtons(deliveredPanel),
    panelButtonsOff: offButtons(deliveredPanel),
  };
  check(
    "AC-04: the badge and the tooltip say a check-in is waiting — ? and the check-in tooltip (UX_GUIDELINES §2.1) — because the settle emits `show()` like a delivery",
    deliveredChrome?.badge === "?" && deliveredChrome?.title === bank["tooltip.checkin"],
    { badge: deliveredChrome?.badge, title: deliveredChrome?.title },
  );
  check(
    "AC-04: the panel shows the check-in card, named for the task, while the session is drifted",
    deliveredPanel.muted.includes(bank["panel.checkIn"].replace("{task}", TASK)) &&
      deliveredSnap?.session?.status === "drifted",
    { muted: deliveredPanel.muted, status: deliveredSnap?.session?.status },
  );
  // The consequence of a settled survivor. `lastIntervention` (shell/engine/engine.ts:263)
  // is worker memory, written only by the `DeliverAlert` effect, and **nothing re-seeds
  // it**: D-097 removed the `readCheckIn` accessor that used to, and `seedFromSnapshot`
  // re-seeds `lastSummaryId` and nothing else. So after the kill it is `undefined`,
  // `buildSnapshot` omits `checkIn` for want of a matching episode id, and nothing had
  // published a `checkIn` before the kill anyway, because the publish in a tick's effect
  // list runs ahead of `DeliverAlert`. So the id the panel would need to ANSWER this
  // check-in does not survive the worker, while the record that would be answered sits in
  // IndexedDB — written by this very wake.
  check(
    "§4.4: the settled survivor's id does NOT survive the worker — the snapshot carries no `checkIn`, though the record it would name was written by this wake (`lastIntervention` is worker memory and nothing re-seeds it)",
    deliveredSnap?.session?.checkIn === undefined && recordsR[0]?.id === interventionR1,
    {
      checkIn: deliveredSnap?.session?.checkIn ?? null,
      recordThatWouldBeAnswered: recordsR[0]?.id,
    },
  );
  // And the half that makes that acceptable rather than a dead end: the panel's Back to
  // task is still LIVE with no check-in to name, because `CheckIn` falls back to
  // `recovery.focusLastTab` — navigation is not a favour withheld for want of an id. It is
  // driven below, after the cooldown window, so the click does not close the episode the
  // cooldown check needs.
  check(
    "§4.4: the panel offers Back to task anyway — with no id to name it falls back to `recovery.focusLastTab`, so the user is never stranded by a restart",
    liveButtons(deliveredPanel).includes(bank["action.back"]),
    { live: liveButtons(deliveredPanel), off: offButtons(deliveredPanel) },
  );
  check(
    "FR-I5: the panel is honest about the action this build does not have — This is relevant is shown, and shown as not available",
    offButtons(deliveredPanel).includes(bank["action.relevant"]) &&
      !liveButtons(deliveredPanel).includes(bank["action.relevant"]),
    { off: offButtons(deliveredPanel), live: liveButtons(deliveredPanel) },
  );

  // ---- the thing D-080 exists for: the cooldown really is SPENT ----
  // This is the check the first version of this file disproved while passing. The
  // survivor has been settled, so Gentle's ten-minute cooldown runs from `attemptedAt`,
  // and the episode still has two repeats left — nothing but the cooldown can keep the
  // product quiet here. The hold is five ticks, comfortably past the ~30 s in which the
  // old behaviour delivered its second check-in. `lastSeenAt` is the liveness proof:
  // `tick()` refreshes it once a minute (LAST_SEEN_REFRESH_MS), so a product that had
  // simply stopped evaluating — which would make this pass for the wrong reason — fails
  // it instead.
  const quietFrom = Date.now();
  await sleep(150_000);
  const quietState = await activeState();
  const quietCreates = (await creates()).filter((e) => e.id === alertIdR);
  summary.steps.cooldownGentle = {
    waitedMs: Date.now() - quietFrom,
    cooldownMin: prefsR.cooldownMin.gentle,
    sinceAttemptMs: Date.now() - (heldState?.pending?.attemptedAt ?? 0),
    policy: quietState?.policy,
    driftPhase: quietState?.drift?.phase,
    alertNotificationsCreated: { atDelivery: alertCreatesAtDelivery, now: quietCreates.length },
    lastSeenAdvancedMs: (quietState?.lastSeenAt ?? 0) - (deliveredState?.lastSeenAt ?? 0),
    repeatsLeft: 3 - (quietState?.policy?.repeatsByEpisode?.[driveR.episodeId] ?? 0),
  };
  check(
    "AC-04 / D-080: the settled survivor SPENT the cooldown — five ticks later the same drifted episode has had nothing more, no notification was created, the count is still one, and the engine was demonstrably still evaluating",
    quietCreates.length === alertCreatesAtDelivery &&
      quietState?.policy?.sessionCount === 1 &&
      quietState?.drift?.phase === "DRIFTED" &&
      (quietState?.lastSeenAt ?? 0) > (deliveredState?.lastSeenAt ?? 0),
    summary.steps.cooldownGentle,
  );

  // ---- the fallback route, driven: navigation without a record ----
  const backNoId = await clickPanel(bank["action.back"]);
  await sleep(3_000);
  const backNoIdTab = await activeTabIn(driveR.win.id);
  const recordAfterFallback = (await interventionsOf(sessionR))[0];
  summary.steps.backWithoutAnId = {
    click: backNoId,
    activeTab: backNoIdTab,
    relevantTab: driveR.relevantTab,
    record: recordAfterFallback,
  };
  check(
    "FR-R2 / §4.4: Back to task with no check-in id still brings the last RELEVANT tab to the front, and records NOTHING against the survivor — an invented response would be a false record",
    backNoId?.clicked === true &&
      backNoIdTab === driveR.relevantTab &&
      recordAfterFallback?.id === interventionR1 &&
      recordAfterFallback?.response === undefined &&
      recordAfterFallback?.respondedAt === undefined,
    summary.steps.backWithoutAnId,
  );

  // ---- AC-08, PARTIAL: a break delivers no check-in, and the break-over prompt comes ----
  const breakReply = await send("break.start", { minutes: 1 });
  await settle();
  const breakState = await activeState();
  const breakChrome = await chromeState();
  const breakCreatesBefore = (await creates()).filter((e) => e.id === alertIdR).length;
  const breakOver = await waitFor(
    () => chromeState(),
    (c) => (c?.notifications ?? []).includes(`fb.break.${sessionR}`),
    120_000,
    3_000,
  );
  const breakCreatesAfter = (await creates()).filter((e) => e.id === alertIdR).length;
  summary.steps.breakPartial = {
    started: breakReply?.ok,
    state: breakState?.session?.state,
    badge: breakChrome?.badge,
    alarms: breakChrome?.alarms,
    breakOverAfterMs: breakOver.waitedMs,
    breakOverSeen: breakOver.ok,
    alertCreates: { before: breakCreatesBefore, after: breakCreatesAfter },
  };
  check(
    "AC-08: break.start from the panel puts the session ON_BREAK, with the break badge and the break-end alarm",
    breakReply?.ok === true &&
      breakState?.session?.state === "ON_BREAK" &&
      breakChrome?.badge === "BRK" &&
      (breakChrome?.alarms ?? []).includes("fb.breakEnd"),
    summary.steps.breakPartial,
  );
  check(
    "AC-08 (ONE-SIDED): no check-in is delivered across the break, and the break-over prompt still arrives — but Gentle's cooldown is also in force here, so the silence has two sufficient causes and this check cannot tell them apart",
    breakOver.ok === true && breakCreatesAfter === breakCreatesBefore,
    summary.steps.breakPartial,
  );
  note(
    "AC-08 is covered here with a ONE-MINUTE break, not §7.4's ten minutes, and with the cooldown " +
      "also running. The `not_active` silence is therefore not isolated. Isolating it needs a session " +
      "whose cooldown has expired and whose caps are not spent at the moment the break covers — about " +
      "four more minutes of wall clock — and is worth adding if §7.4 is to be claimed in full.",
  );

  const stoppedR = await send("session.stop", {});
  await settle();
  check("session R: the session stops cleanly", stoppedR?.ok === true, stoppedR);
  await closeWindow(driveR.win.id);

  // ====================================================================== session C
  // AC-06 over a real sequence: cooldown, then caps, then a control that proves the
  // sequence was still live.
  const prefsC = await writePrefs(
    {
      driftThresholdSec: 60,
      cooldownMin: { gentle: 10, adaptive: 5, strict: 3 },
      maxPerHour: 1,
      maxPerSession: 1,
    },
    "session C, strict, caps at 1",
  );
  const COOLDOWN_MS = prefsC.cooldownMin.strict * 60_000;
  await pinActive();
  const startedC = await send("session.start", { draft: draftFor("strict") });
  const sessionC = startedC?.data?.sessionId;
  check(
    "session C: a Strict session starts from the panel",
    startedC?.ok === true && typeof sessionC === "string",
    startedC,
  );
  if (typeof sessionC !== "string") throw new Error("session C did not start");
  const alertIdC = `fb.alert.${sessionC}`;
  await settle();

  // ---- D-067 / D-072: the notice reaches the panel, in words ----
  const snapC = await snapshotOf();
  const panelC = await panel();
  summary.steps.strictNotice = {
    snapshot: snapC?.notices ?? [],
    panel: panelC.notices,
    mode: snapC?.session?.mode,
  };
  // **The code this asserts moved on purpose (D-098, D-102), and the assertion did not
  // drift.** D-067 is still what is under test: a Strict session whose ladder cannot reach
  // its top rung is told so **as soon as the session exists**, before any check-in, and the
  // sentence reaches the panel in the bank's own words (D-072).
  //
  // What changed is which sentence that is. On this profile the deliverable set is `{badge,
  // panel, notification}` — no `sound` (Day 17) and no `overlay`, because the host
  // permission and `prefs.overlay.enabled` are both off — so the ladder is missing both
  // channels, and D-098 ruled that the sentence a user gets is the one they can act on.
  // `overlay_disabled` names something they can change: turning full-page reminders on
  // brings rung 3 back. `alert_channel_unavailable` names a channel that does not exist in
  // this version at all, which they can do nothing about, and before D-098 it won every
  // time — including here — because `sound` is missing from every set a shipped build can
  // produce. D-102 moved this assertion to the code that is now correct for this build.
  check(
    "D-067/D-098: a STRICT session, whose ladder cannot reach its top rung on this build, raises overlay_disabled — the actionable gap — as soon as the session exists",
    (snapC?.notices ?? []).some((n) => n.code === "overlay_disabled"),
    summary.steps.strictNotice.snapshot,
  );
  check(
    "D-072: that notice REACHES THE PANEL, in the bank's own words — the half that was published and never shown until Day 15",
    panelC.notices.includes(bank["notice.overlay_disabled"]),
    summary.steps.strictNotice.panel,
  );

  const driveC = await driveToDrifted("session C", DRIFT_MS);
  const firstC = await waitForState((s) => s?.policy?.sessionCount === 1, 150_000, 2_000);
  await settle();
  const firstCreatesC = (await creates()).filter((e) => e.id === alertIdC);
  summary.steps.strictFirst = {
    waitedMs: firstC.waitedMs,
    policy: firstC.value?.policy,
    created: firstCreatesC,
  };
  check(
    "session C: the first check-in of the Strict session is delivered and counted once",
    firstC.ok === true &&
      firstCreatesC.length === 1 &&
      firstC.value?.policy?.sessionCount === 1 &&
      firstC.value?.policy?.repeatsByEpisode?.[driveC.episodeId] === 1,
    summary.steps.strictFirst,
  );
  check(
    "§3 / §5.2: Strict's first rung is level 1, which is all this build can deliver, so the user sees the level-1 copy — levels 2 and 3 are decided and never delivered (ALERT_SPEC §6)",
    firstC.value?.policy?.level === 1 && firstCreatesC[0]?.message === bank["nudge.l1"][0].replace("{task}", TASK),
    { level: firstC.value?.policy?.level, message: firstCreatesC[0]?.message },
  );
  const deliveredAtC = firstC.value?.policy?.lastDeliveredAt;
  if (typeof deliveredAtC !== "number")
    throw new Error("session C never delivered its first check-in: the cooldown and cap waits below have no anchor");

  // ---- inside the cooldown ----
  const midCooldownAt = deliveredAtC + Math.floor(COOLDOWN_MS * 0.6);
  await sleep(Math.max(0, midCooldownAt - Date.now()));
  const midState = await activeState();
  const midCreates = (await creates()).filter((e) => e.id === alertIdC);
  summary.steps.strictCooldown = {
    cooldownMin: prefsC.cooldownMin.strict,
    sinceDeliveryMs: Date.now() - deliveredAtC,
    created: midCreates.length,
    policy: midState?.policy,
    driftPhase: midState?.drift?.phase,
  };
  check(
    "AC-06: inside the cooldown, nothing more is delivered — and the state says why this is the cooldown's doing: still DRIFTED, not muted, two repeats left, neither cap reached at the time of the first delivery",
    midCreates.length === 1 &&
      midState?.policy?.sessionCount === 1 &&
      midState?.drift?.phase === "DRIFTED" &&
      midState?.policy?.mutedUntil === undefined &&
      midState?.policy?.repeatsByEpisode?.[driveC.episodeId] === 1,
    summary.steps.strictCooldown,
  );

  // ---- past the cooldown, with the caps at 1 ----
  const pastCooldownAt = deliveredAtC + COOLDOWN_MS + 45_000;
  await sleep(Math.max(0, pastCooldownAt - Date.now()));
  const cappedState = await activeState();
  const cappedCreates = (await creates()).filter((e) => e.id === alertIdC);
  summary.steps.strictCaps = {
    sinceDeliveryMs: Date.now() - deliveredAtC,
    cooldownMs: COOLDOWN_MS,
    maxPerHour: prefsC.maxPerHour,
    maxPerSession: prefsC.maxPerSession,
    created: cappedCreates.length,
    policy: cappedState?.policy,
    driftPhase: cappedState?.drift?.phase,
    lastSeenAdvancedMs: (cappedState?.lastSeenAt ?? 0) - (firstC.value?.lastSeenAt ?? 0),
  };
  check(
    "AC-06: past the cooldown the caps hold the line — one delivery in a session capped at one per session and one per hour, with the episode still DRIFTED and the engine still evaluating (lastSeenAt advanced)",
    cappedCreates.length === 1 &&
      cappedState?.policy?.sessionCount === 1 &&
      Date.now() - deliveredAtC > COOLDOWN_MS &&
      cappedState?.drift?.phase === "DRIFTED" &&
      (cappedState?.lastSeenAt ?? 0) > (firstC.value?.lastSeenAt ?? 0),
    summary.steps.strictCaps,
  );
  note(
    "WHICH limit refused the second check-in cannot be read from outside the product: `decideAlert` names " +
      "every silence (§1.2) but nothing persists the reason, so `cooldown`, `session_cap` and `hourly_cap` " +
      "are indistinguishable in storage, in the snapshot and in the diag. The attribution above is by " +
      "ELIMINATION (cooldown expired, episode repeats not spent, not muted, still DRIFTED and ACTIVE) plus " +
      "the control below, which lifts only the caps. Named as such rather than claimed.",
  );

  // ---- the control: lift ONLY the caps, change nothing else ----
  const prefsC2 = await writePrefs({ maxPerHour: 6, maxPerSession: 12 }, "session C, caps lifted");
  const secondC = await waitForState((s) => s?.policy?.sessionCount === 2, 120_000, 2_000);
  await settle();
  const secondCreates = (await creates()).filter((e) => e.id === alertIdC);
  const secondSnap = await snapshotOf();
  summary.steps.capsLifted = {
    waitedMs: secondC.waitedMs,
    maxPerHour: prefsC2.maxPerHour,
    maxPerSession: prefsC2.maxPerSession,
    policy: secondC.value?.policy,
    created: secondCreates,
    checkIn: secondSnap?.session?.checkIn ?? null,
  };
  check(
    "AC-06 (the control that makes the two checks above mean something): with the caps lifted and NOTHING else changed, the second check-in arrives on the next tick",
    secondC.ok === true &&
      secondCreates.length === 2 &&
      secondC.value?.policy?.sessionCount === 2 &&
      secondC.value?.policy?.repeatsByEpisode?.[driveC.episodeId] === 2,
    summary.steps.capsLifted,
  );
  check(
    "§1.3: a repeat inside the same episode does not open a fresh conversation — it is the repeat copy, not the opening one",
    secondCreates[1]?.message === bank["nudge.repeat"].replace("{task}", TASK) &&
      secondCreates[1]?.message !== secondCreates[0]?.message,
    { first: secondCreates[0]?.message, repeat: secondCreates[1]?.message },
  );
  check(
    "§5.2 / D-067: the repeat Strict would have escalated to level 2 is delivered at level 1, the ceiling this build can perform — the clamp's only visible consequence",
    secondC.value?.policy?.level === 1 && secondSnap?.session?.checkIn?.level === 1,
    { level: secondC.value?.policy?.level, snapshot: secondSnap?.session?.checkIn ?? null },
  );
  const stoppedC = await send("session.stop", {});
  await settle();
  check("session C: the session stops cleanly", stoppedC?.ok === true, stoppedC);
  await closeWindow(driveC.win.id);

  // ====================================================================== session M
  // FR-I11 / §2.1: the user's own choice, before every cap and cooldown.
  await writePrefs({ driftThresholdSec: 60, maxPerHour: 6, maxPerSession: 12 }, "session M, gentle");
  await pinActive();
  const startedM = await send("session.start", { draft: draftFor("gentle") });
  const sessionM = startedM?.data?.sessionId;
  check(
    "session M: a third session starts from the panel",
    startedM?.ok === true && typeof sessionM === "string",
    startedM,
  );
  if (typeof sessionM !== "string") throw new Error("session M did not start");
  const alertIdM = `fb.alert.${sessionM}`;
  const muted = await send("mute.set", { minutes: 15 });
  await settle();
  const mutedSnap = await snapshotOf();
  summary.steps.mute = { reply: muted, mutedUntil: mutedSnap?.session?.mutedUntil ?? null };
  check(
    "FR-I11: mute.set through the router mutes the session, and the panel is told when the quiet ends",
    muted?.ok === true &&
      typeof muted?.data?.mutedUntil === "number" &&
      mutedSnap?.session?.mutedUntil === muted.data.mutedUntil,
    summary.steps.mute,
  );

  const driveM = await driveToDrifted("session M", DRIFT_MS);
  // Two ticks past the crossing: in session R the same sequence had delivered by now.
  await sleep(70_000);
  const mutedState = await activeState();
  const mutedChrome = await chromeState();
  const mutedCreates = (await creates()).filter((e) => e.id === alertIdM);
  summary.steps.mutedDrift = {
    policy: mutedState?.policy,
    driftPhase: mutedState?.drift?.phase,
    created: mutedCreates.length,
    badge: mutedChrome?.badge,
    notifications: mutedChrome?.notifications,
  };
  check(
    "FR-I11 / §2.1: a muted session that reaches DRIFTED with both caps free and no prior delivery is left completely alone — no notification, no count, no check-in badge",
    mutedState?.drift?.phase === "DRIFTED" &&
      mutedCreates.length === 0 &&
      mutedState?.policy?.sessionCount === 0 &&
      mutedState?.pending === undefined &&
      mutedChrome?.badge === "ON" &&
      !(mutedChrome?.notifications ?? []).includes(alertIdM),
    summary.steps.mutedDrift,
  );

  // The control: lift the mute and change nothing else.
  const unmuted = await send("mute.set", { minutes: 0 });
  const deliveredM = await waitForState((s) => s?.policy?.sessionCount === 1, 120_000, 2_000);
  await settle();
  const unmutedChrome = await chromeState();
  const unmutedCreates = (await creates()).filter((e) => e.id === alertIdM);
  summary.steps.unmuted = {
    reply: unmuted,
    waitedMs: deliveredM.waitedMs,
    policy: deliveredM.value?.policy,
    created: unmutedCreates.length,
    badge: unmutedChrome?.badge,
  };
  check(
    "FR-I11 (the control): with the mute lifted and nothing else changed, the same drift gets its check-in on the next tick",
    unmuted?.ok === true &&
      deliveredM.ok === true &&
      unmutedCreates.length === 1 &&
      deliveredM.value?.policy?.sessionCount === 1 &&
      unmutedChrome?.badge === "?",
    summary.steps.unmuted,
  );

  // ---- FR-I5 / FR-R2: answering a check-in, by both routes ----
  // This runs HERE, in session M, and not in session R, because the only check-in session
  // R has is a survivor settled at startup — and the engine's `lastIntervention`, which is
  // where `sw.ts`'s button listener gets the intervention a click belongs to, does not
  // survive the worker (see the known-consequence check above). Session M's check-in was
  // decided, delivered and counted inside one live worker, which is the ordinary case the
  // two buttons exist for.
  skip(
    "a real click on a notification button",
    "Chrome exposes no way to click a notification button from a test. The real listener " +
      "registered by src/shell/sw.ts is run instead, through chrome.notifications.onButtonClicked.dispatch " +
      "inside the worker (probed as available in this Chrome): the listener, the responder, the " +
      "InterventionRecord write and the tab focus are all real; only the click itself is synthesized.",
  );
  const dispatchButton = (index) =>
    swEval(async (i) => {
      const ev = chrome.notifications.onButtonClicked;
      if (typeof ev.dispatch !== "function") return { dispatched: false, why: "no dispatch on this build" };
      ev.dispatch(`fb.alert.${globalThis.__fbSessionId}`, i);
      return { dispatched: true };
    }, index);
  await swEval((id) => {
    globalThis.__fbSessionId = id;
    return true;
  }, sessionM);
  // Button 1 first — "This is relevant" — which this build refuses. If it recorded a
  // response anyway, a user would have told the product something it then ignored.
  const relevantClick = await dispatchButton(1);
  summary.notificationButtons = { dispatchAvailable: relevantClick?.dispatched === true };
  await sleep(3_000);
  const afterRelevant = (await interventionsOf(sessionM))[0];
  check(
    "FR-I5: the notification's second button runs the real listener and the product refuses it rather than recording something it cannot act on",
    relevantClick?.dispatched === true && afterRelevant?.response === undefined,
    { dispatched: relevantClick, record: afterRelevant },
  );

  // "Back to task" from the PANEL: a real DOM click on the real button.
  const backClick = await clickPanel(bank["action.back"]);
  await sleep(3_000);
  const afterBack = (await interventionsOf(sessionM))[0];
  const focusedTab = await activeTabIn(driveM.win.id);
  summary.steps.respondBack = {
    click: backClick,
    record: afterBack,
    activeTab: focusedTab,
    relevantTab: driveM.relevantTab,
  };
  check(
    "FR-I5: clicking Back to task in the panel records the response against that intervention",
    backClick?.clicked === true && afterBack?.response === "back" && typeof afterBack?.respondedAt === "number",
    summary.steps.respondBack,
  );
  check("FR-R2: the response brought the last RELEVANT tab back to the front", focusedTab === driveM.relevantTab, {
    activeTab: focusedTab,
    relevantTab: driveM.relevantTab,
  });
  // And button 0 through the notification listener: the same responder, reached the other
  // way, on a record the panel has ALREADY answered.
  //
  // This assertion used to read "the record is answered again, later", on a fresh
  // `respondedAt`, and it failed the first time it ran after D-079 — correctly. The
  // record now keeps the FIRST answer: it has room for one `response` and one
  // `respondedAt`, so a second write does not add an answer, it destroys the one the
  // user actually gave. What still has to be proved is that the listener really arrived,
  // which a frozen record alone cannot show — so the proof is the side effect it is
  // allowed to have. The action runs every time (someone who presses "Back to task"
  // twice means it twice); only the record is protected.
  //
  // A broken product here either overwrites `respondedAt` — the defect — or does nothing
  // at all, which is the D-079 defect the notification listener was fixed for.
  // `irrelevantTab` is the whole Tab object `chrome.tabs.create` answered with, while
  // `relevantTab` is already an id (`win.tabs[0].id`) — so this needs `.id` and the
  // comparison below needs it too.
  const irrelevantTabId = driveM.irrelevantTab?.id;
  await focusTab(irrelevantTabId);
  const movedAway = await activeTabIn(driveM.win.id);
  const backDispatch = await dispatchButton(0);
  await sleep(3_000);
  const afterBackAgain = (await interventionsOf(sessionM))[0];
  const refocused = await activeTabIn(driveM.win.id);
  summary.steps.respondBackAgain = {
    dispatched: backDispatch,
    movedAway,
    refocused,
    irrelevantTab: irrelevantTabId,
    relevantTab: driveM.relevantTab,
    before: afterBack?.respondedAt,
    after: afterBackAgain?.respondedAt,
  };
  check(
    "FR-I5 / D-079: the notification's first button reaches the same responder as the panel's — it acts again, and the FIRST answer is left standing",
    backDispatch?.dispatched === true &&
      movedAway === irrelevantTabId &&
      refocused === driveM.relevantTab &&
      afterBackAgain?.response === "back" &&
      afterBackAgain?.respondedAt === afterBack?.respondedAt,
    summary.steps.respondBackAgain,
  );

  // ====================================================================== the privacy sweep
  // PRD §9 / AC-16 and DATA_MODEL §2, over the two data surfaces this day ADDED: the
  // stored `InterventionRecord` and the words of a check-in notification. Neither existed
  // when study.mjs's step 13 was written, so neither has been swept end to end before.
  // This runs while session M is still ACTIVE — so `session.active` is in the sweep too,
  // with an open context and a live drift episode — and after sessions R and C have been
  // written to IndexedDB, so it covers records, segments and the live state at once.
  //
  // What may never appear ANYWHERE: a page title, a URL, a path, the port. What may appear
  // only in the fields DATA_MODEL designates for it: a host (`segment.host`, `pending.host`,
  // the allowlist the user typed). The task label is the user's OWN words and is expected
  // everywhere, so it is not swept for.
  // The port is swept for as `:<port>/`, never bare: a bare 5-digit port can collide with
  // the leading digits of a stored millisecond count, which would fail this run at random.
  const PRIVACY_FORBIDDEN = [TITLES.relevant, TITLES.irrelevant, "/page?t=", "http://", `:${PORT}/`];
  const HOST_FIELDS = ["host", "relevantHosts", "allowedHosts"];
  const sweepStores = await readStores();
  // The harness's own scratch key is EXCLUDED, and the exclusion is the point of this
  // comment rather than a convenience: `__fb_e2e_creates` holds the arguments the product
  // passed to `chrome.notifications.create`, which is harness data about a call, not
  // product storage. The product hands a page title to Chrome for one notification and
  // never stores it (D-015 — the recovery notification names the tab the user came back
  // to), so that copy legitimately contains things nothing at rest may contain. Excluding
  // it would hide exactly that, so the check-in copy inside it is swept SEPARATELY below,
  // where the rule is stricter: a check-in's words may carry no title and no host at all.
  const sessionAreaSwept = { ...sweepStores.sessionArea };
  delete sessionAreaSwept[CREATE_LOG_KEY];
  const stored = {
    local: sweepStores.local,
    session: sessionAreaSwept,
    sessions: sweepStores.sessions,
    segments: sweepStores.segments,
    interventions: sweepStores.interventions,
  };
  const stripHosts = (v) =>
    Array.isArray(v)
      ? v.map(stripHosts)
      : v !== null && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v)
              .filter(([k]) => !HOST_FIELDS.includes(k))
              .map(([k, x]) => [k, stripHosts(x)]),
          )
        : v;
  const storedText = JSON.stringify(stored);
  const strippedText = JSON.stringify(stripHosts(stored));
  const alertCopy = (sweepStores.sessionArea[CREATE_LOG_KEY] ?? []).filter((e) => String(e.id).startsWith("fb.alert."));
  const copyText = JSON.stringify(alertCopy);
  summary.steps.privacy = {
    sweptAreas: Object.keys(stored),
    storedBytes: storedText.length,
    counts: {
      sessions: sweepStores.sessions.length,
      segments: sweepStores.segments.length,
      interventions: sweepStores.interventions.length,
    },
    forbiddenFound: PRIVACY_FORBIDDEN.filter((f) => storedText.includes(f)),
    hostsOutsideTheirFields: [RELEVANT_HOST, IRRELEVANT_HOST].filter((h) => strippedText.includes(h)),
    interventionKeys: [...new Set(sweepStores.interventions.flatMap((r) => Object.keys(r)))].sort(),
    checkInCopySwept: alertCopy.length,
    scratchKeyExcluded: CREATE_LOG_KEY,
  };
  check(
    "privacy: no page title, URL, path or port appears ANYWHERE the product stores — local, session, SessionRecords, segments and InterventionRecords",
    summary.steps.privacy.forbiddenFound.length === 0 && storedText.length > 0,
    { found: summary.steps.privacy.forbiddenFound, swept: summary.steps.privacy.counts },
  );
  check(
    "privacy: the hosts this run visited appear ONLY in the fields DATA_MODEL designates for them (segment.host, pending.host, the allowlist) and nowhere else",
    summary.steps.privacy.hostsOutsideTheirFields.length === 0,
    summary.steps.privacy.hostsOutsideTheirFields,
  );
  check(
    "privacy (the day's first new surface): an InterventionRecord carries no host and no title — not as a field, not in any value (DATA_MODEL §2)",
    sweepStores.interventions.length > 0 &&
      sweepStores.interventions.every(
        (r) =>
          !Object.keys(r).some((k) => k === "host" || k === "title" || k === "url") &&
          ![RELEVANT_HOST, IRRELEVANT_HOST, TITLES.relevant, TITLES.irrelevant].some((v) =>
            JSON.stringify(r).includes(v),
          ),
      ),
    { records: sweepStores.interventions.length, keys: summary.steps.privacy.interventionKeys },
  );
  check(
    "privacy (the day's second new surface): the words of every check-in notification carry the task label and nothing else about the page — no host, no title, no URL",
    alertCopy.length > 0 &&
      ![RELEVANT_HOST, IRRELEVANT_HOST, TITLES.relevant, TITLES.irrelevant, "http://"].some((v) =>
        copyText.includes(v),
      ),
    { swept: alertCopy.length, sample: alertCopy[0]?.message },
  );

  const stoppedM = await send("session.stop", {});
  await settle();
  check("session M: the session stops cleanly", stoppedM?.ok === true, stoppedM);
  await closeWindow(driveM.win.id);

  // ====================================================================== closing
  skip(
    "Alt+Shift+M (the mute-and-pause shortcut)",
    "chrome.commands has no programmatic trigger, so the key press itself is an owner check " +
      "(tests/manual/OWNER_CHECKS.md). The command it sends, mute.set, is covered above through the router.",
  );
  skip(
    "what a user sees at intervention levels 2 and 3",
    "ADR-0009 replaced the integer ceiling with a per-decision channel set: here that set is `BASE_CHANNELS` " +
      "(badge, panel, notification) with no `overlay` added, because the host permission and the overlay " +
      "preference are both off in this profile, and `sound` is Day 17 — so rung 2 and rung 3 both clamp to " +
      "level 1. The decision is unit-tested; the delivery cannot exist here (ALERT_SPEC §6).",
  );
  skip(
    "real OS suppression of a notification (FR-I10's `failed` outcome)",
    "Notifications are created successfully in this headless profile, and nothing exposed to a test can " +
      "make Chrome refuse one, so the `failed` branch — no cap spent, the notifications_unavailable notice " +
      "— is unit-tested only (ALERT_SPEC §6).",
  );

  // The harness's own key does not belong in the extension's storage once the run is over.
  await page.evaluate(async (k) => chrome.storage.session.remove(k), CREATE_LOG_KEY);
  const leftovers = await page.evaluate(async () => Object.keys(await chrome.storage.session.get(null)));
  check(
    "the harness leaves no key of its own behind in the extension's storage",
    !leftovers.includes(CREATE_LOG_KEY),
    leftovers,
  );
  check("no panel command went unanswered during the run", timedOutCommands.length === 0, timedOutCommands);
  check("the panel page threw nothing during the run", pageErrors.length === 0, pageErrors);
} catch (err) {
  fail(`harness: ${err?.message ?? err}`);
} finally {
  clearInterval(pinTimer);
  await browser?.close().catch(() => undefined);
  await new Promise((resolve) => server.close(resolve));
  rmSync(profile, { recursive: true, force: true });
}

done();
