// Day 14 e2e, real Chrome: the full scripted study session (INTEGRATION_SPEC §2) and
// AC-10, network silence across it.
//
// One Chrome, one profile, ONE session, the real clock. Every seam of INTEGRATION_SPEC
// §1 is crossed in order, in one browser:
//
//   S1  panel → router → engine → storage   every command is sent with
//       `chrome.runtime.sendMessage` from a loaded `sidepanel.html`, so the real §2
//       sender validation and §1 envelope validation see a real sender.
//   S2  engine → ui.snapshot → panel render where the script asserts what the panel
//       SHOWS, the rendered DOM of that page is read, not only the snapshot.
//   S3  monitor → engine → snapshot status  real windows and real tab switches.
//   S4  drift accumulator ← real observation  real `chrome.tabs` events, the real
//       classifier, the real reducer, the real clock.
//   S5  pause/break → the clock the panel shows  (D-055).
//   S6  session end → summary → lastSummaryId  from real segments.
//   S7  every context ↔ the network  (AC-10, below).
//
// NO TIME STUBBING INSIDE THE EXTENSION. The engine reads `systemClock` and the
// reducer's elapsed-time guards stay honest. The run is made short by lowering the drift
// thresholds to the legal floors `validate.ts` allows — `driftThresholdSec` 60,
// `recoveryThresholdSec` 10 — with a direct preferences write before the session starts,
// which is then read back through the `prefs.get` command, so a rejected write fails the
// run instead of silently leaving 90 s in place.
//
// AC-10 is observed the way `smoke.mjs` does it: browser-level `Target.setAutoAttach`
// with `waitForDebuggerOnStart`, so the service worker is observed before its first line
// runs, with the same positive controls — a run that sees nothing because the observer
// broke FAILS. The contexts actually observed are listed in the summary.
//
//   *** THE CONTENT-SCRIPT CONTEXT IS NOT COVERED, because there is no content script. ***
//   D-058 moved the overlay bundle and the injection wiring to Day 16; AC-10 is TESTED
//   here for the service worker, every extension page and the offscreen document only.
//
// HEADLESS LIMITS (they are reported as skips or as harness patches, never as passes):
//   * No window manager, so `chrome.windows.update(id, {focused: true})` does nothing;
//     window focus is driven by CREATING a window, as in `observation.mjs`.
//   * An unpacked extension gets no incognito access, so nothing private is driven here.
//   * `chrome.idle.queryState` answers **`idle` always** in headless Chrome — at every
//     threshold, and after synthesized CDP input (the measured platform fact recorded in
//     `tests/e2e/attention.mjs`'s header). Attention would therefore be IDLE for the
//     whole run, and DRIFT_SPEC §2 / D-006 pause the accumulator for any attention other
//     than ACTIVE_INPUT, so steps 5 and 6 could not be driven at all. The harness
//     therefore patches `chrome.idle.queryState` in the service worker to answer
//     `active` BEFORE the session starts, and the engine reads it at `session.start`
//     (D-035). That is a patch of the **platform signal**, from the harness, at the
//     boundary — the same technique `observation.mjs` uses for its tab-call counters.
//     Nothing in `src/` learns about it; no clock and no drift arithmetic is faked; what
//     Chrome really answered is reported in the summary as `realIdleState`. Attention is
//     asserted to be ACTIVE_INPUT at **each** of the four drift checkpoints — session
//     start, DRIFT_PENDING, DRIFTED and the return to ON_TASK — and the patch's own
//     survival is asserted as well (it lives in the worker's memory, so a service-worker
//     re-evaluation would drop it and Startup would re-read the real `idle`). If the
//     patch ever stops working the run fails loudly instead of measuring nothing.
//
// THE DEADLOCK WINDOW (D-062). The recovery title gate reads the observe-context cache,
// and reaches the engine queue only on a cache MISS, so the regression test for D-062
// exists only if the cache is cold when `ShowRecovery` runs. `CONTEXT_TTL_MS` is 30 s
// (src/shell/observation/context.ts), and the cache is warmed by the tab activate that
// begins the return. `recoveryThresholdSec` is therefore set to 45 s — legal up to 120
// (src/core/storage/validate.ts §prefs) and deliberately NOT the floor — and the
// RECOVERING → ON_TASK transition is driven by the ticks alone, with no tab or window
// event in between to re-warm the cache. The run then measures the gap from the activate
// to the recovery notification appearing and asserts it really exceeded the TTL, so the
// check states what it proves. The drift floor stays at its legal floor of 60 s.
//
// Pages come from a local HTTP server on 127.0.0.1 with `*.localhost` hosts, which Chrome
// resolves to loopback itself, so nothing leaves the machine.
//
// Builds nothing itself: run `npm run build` first.
// Usage: node tests/e2e/study.mjs   Env: CHROME_PATH (default: local Google Chrome)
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
  observer: {
    attachedBeforeStart: [],
    targets: 0,
    contextsObserved: [],
    contentScript: "NOT COVERED: no content script exists yet (D-058 moved the overlay to Day 16)",
  },
  steps: {},
  checks: [],
  skips: [],
  external: [],
  controls: {},
  errors: [],
  notes: [],
};
const fail = (msg) => summary.errors.push(msg);
const note = (msg) => summary.notes.push(msg);
const check = (name, pass, detail) => {
  summary.checks.push({ name, pass: !!pass, ...(detail !== undefined && { detail }) });
  if (!pass) fail(`check failed: ${name}`);
};
/** A step that cannot be driven here: reported, never counted as a pass. */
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

// ---- the pages of the script ----------------------------------------------------
// The sentence the session is parsed from, and the two hosts. The task's own words are
// what the classifier builds its vocabulary from, so the IRRELEVANT title below shares no
// word with them: `shop.localhost` is a host nobody allowed and its title matches nothing,
// which is CLASSIFIER_SPEC step 9 (LIKELY_IRRELEVANT / not_allowed_no_match). The probe
// that verified both verdicts before these steps were written is reported in `steps.classes`.
const SENTENCE = "finish my linear algebra problem set in 45 minutes using khanacademy.org";
const RELEVANT_HOST = "study.localhost";
const IRRELEVANT_HOST = "shop.localhost";
const TITLES = {
  relevant: "Linear algebra problem set, chapter three",
  irrelevant: "Best gaming chairs 2026 deals",
};
const SECRET_PATH = "/zzstudypathzz";
const CONTROL_PATH = "/__fb_network_control";

const serverHits = [];
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname.includes(CONTROL_PATH)) {
    serverHits.push(req.url);
    res.end("control");
    return;
  }
  const title = (url.searchParams.get("t") ?? "Untitled test page").replace(/[<&]/g, "");
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(
    `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>t</h1></body></html>`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const PORT = server.address().port;
const controlBase = `http://127.0.0.1:${PORT}`;
const pageUrl = (host, title) => `http://${host}:${PORT}${SECRET_PATH}?t=${encodeURIComponent(title)}`;

// ---- network observation (smoke.mjs's idiom) --------------------------------------
let phase = "main"; // "main" | "controls"
const observed = new Map(); // sessionId -> record
const isExt = (url) => url.startsWith("chrome-extension://");

const profile = mkdtempSync(join(tmpdir(), "fb-study-"));
let browser;
try {
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    userDataDir: profile,
    enableExtensions: true, // installed below, after the observer is attached
    protocolTimeout: 120_000,
    args: ["--no-first-run", "--no-default-browser-check"],
  });
  summary.chrome = await browser.version();

  const cdp = await browser.target().createCDPSession();
  const connection = cdp.connection();
  const AUTO_ATTACH = {
    autoAttach: true,
    waitForDebuggerOnStart: true,
    flatten: true,
    filter: [{ type: "browser", exclude: true }, { type: "page", exclude: true }, {}],
  };
  const TAB_CHILD_ATTACH = { ...AUTO_ATTACH, filter: [{ type: "tab", exclude: true }, {}] };
  const onAttached = async ({ sessionId, targetInfo, waitingForDebugger }) => {
    const session = connection.session(sessionId);
    if (!session) return;
    if (targetInfo.type === "tab") {
      session.on("Target.attachedToTarget", onAttached);
      await session.send("Target.setAutoAttach", TAB_CHILD_ATTACH);
      await session.send("Runtime.runIfWaitingForDebugger").catch(() => undefined);
      return;
    }
    if (waitingForDebugger && isExt(targetInfo.url)) summary.observer.attachedBeforeStart.push(targetInfo.url);
    const rec = {
      targetId: targetInfo.targetId,
      type: targetInfo.type,
      url: targetInfo.url,
      waitingForDebugger,
      requests: [],
      failed: [],
      consoleErrors: [],
      exceptions: [],
      logErrors: [],
      controlRequests: [],
      controlFailed: [],
      controlLogs: [],
    };
    observed.set(sessionId, rec);
    summary.observer.targets++;
    session.on("Network.requestWillBeSent", (e) => {
      const url = e.request.url;
      if (url.includes(CONTROL_PATH)) return void rec.controlRequests.push(url);
      rec.requests.push(url);
      // AC-10: anything an EXTENSION context asks for that is neither this extension's
      // own origin nor a data: URL has left the extension.
      if (!isExt(url) && !url.startsWith("data:") && isExt(rec.url))
        summary.external.push({ from: rec.url, url, phase });
    });
    session.on("Network.loadingFailed", (e) => {
      const entry = { blockedReason: e.blockedReason ?? null, error: e.errorText };
      (phase === "controls" ? rec.controlFailed : rec.failed).push(entry);
    });
    session.on("Runtime.consoleAPICalled", (e) => {
      if (e.type === "error" && phase === "main")
        rec.consoleErrors.push(e.args.map((a) => a.value ?? a.description).join(" "));
    });
    session.on("Runtime.exceptionThrown", (e) => {
      if (phase === "main") rec.exceptions.push(e.exceptionDetails.exception?.description ?? e.exceptionDetails.text);
    });
    session.on("Log.entryAdded", ({ entry }) => {
      if (entry.level !== "error") return;
      if (phase === "controls") rec.controlLogs.push(`${entry.source}: ${entry.text}`);
      else rec.logErrors.push(`${entry.source}: ${entry.text}`);
    });
    try {
      await Promise.all([session.send("Network.enable"), session.send("Runtime.enable"), session.send("Log.enable")]);
    } catch {
      // Some target types don't support every domain; observation is best effort there.
    }
    await session.send("Runtime.runIfWaitingForDebugger").catch(() => undefined);
  };
  cdp.on("Target.attachedToTarget", onAttached);
  cdp.on("Target.targetInfoChanged", ({ targetInfo }) => {
    for (const rec of observed.values()) if (rec.targetId === targetInfo.targetId) rec.url = targetInfo.url;
  });
  await cdp.send("Target.setDiscoverTargets", { discover: true });
  await cdp.send("Target.setAutoAttach", AUTO_ATTACH);

  const extId = await browser.installExtension(dist);
  const origin = `chrome-extension://${extId}/`;
  summary.extensionId = extId;
  const isSw = (t) => t.type() === "service_worker" && t.url() === `${origin}sw.js`;
  const swTarget = await browser.waitForTarget(isSw, { timeout: 15_000 });
  const sw = await swTarget.worker();
  check(
    "AC-10: the observer attached to the service worker BEFORE its first line ran",
    summary.observer.attachedBeforeStart.includes(`${origin}sw.js`),
    summary.observer.attachedBeforeStart,
  );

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
  // after its target exists — and with `waitForDebuggerOnStart` the gap is observable, so
  // every `swEval` below would otherwise race it.
  const swReady = await (async () => {
    for (let i = 0; i < 50; i++) {
      const ok = await swEval(() => typeof chrome !== "undefined" && typeof chrome.idle === "object").catch(
        () => false,
      );
      if (ok === true) return true;
      await sleep(200);
    }
    return false;
  })();
  check("the service worker's chrome bindings came up", swReady === true);

  // ---- the attention signal (see the header) ----
  const idlePatch = await swEval(async () => {
    const real = chrome.idle.queryState.bind(chrome.idle);
    const reported = await real(60).catch(() => "unavailable");
    chrome.idle.queryState = () => Promise.resolve("active");
    return { reported, patched: (await chrome.idle.queryState(60)) === "active" };
  });
  summary.realIdleState = idlePatch?.reported ?? null;
  check(
    "the harness can supply the ACTIVE_INPUT platform signal the drift rule needs",
    idlePatch?.patched === true,
    idlePatch,
  );
  if (idlePatch?.reported !== "active") {
    note(
      `chrome.idle.queryState really answered "${idlePatch?.reported}" in this browser, so attention would ` +
        "have been IDLE for the whole run and DRIFT_SPEC §2 / D-006 would have paused the accumulator. The " +
        "harness patched that one platform read (see the file header); the clock, the classifier, the " +
        "reducer and the drift arithmetic are all real.",
    );
  }

  // ---- the panel: the only thing the "user" touches ----
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e?.message ?? e)));
  await page.goto(origin + "sidepanel.html", { waitUntil: "load", timeout: 15_000 });

  let seq = 0;
  /**
   * S1: a real envelope from a real `sidepanel.html` sender.
   *
   * The race is in the PAGE, not in the harness: a command the service worker never
   * answers then becomes a named, reported failure (`harness_timeout`) at the step that
   * sent it, instead of killing the run 60 s later with a CDP protocol timeout that says
   * nothing about which command it was.
   */
  const SEND_TIMEOUT_MS = 20_000;
  const timedOutCommands = [];
  const send = async (type, payload) => {
    const reply = await sendRaw(type, payload);
    if (reply?.error === "harness_timeout" || reply?.error === "harness_threw") timedOutCommands.push({ type, reply });
    return reply;
  };
  const sendRaw = (type, payload) =>
    page.evaluate(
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
      [{ v: 1, id: `e2e-study-${++seq}`, type, payload }, SEND_TIMEOUT_MS],
    );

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
  const activeState = async () => (await readStores()).local["session.active"];

  /** S2: what the panel actually DRAWS, read from its rendered DOM. */
  const panel = () =>
    page.evaluate(() => {
      const text = (el) => (el === null ? null : (el.textContent ?? ""));
      const muted = [...document.querySelectorAll("p.fb-muted")].map((p) => p.textContent ?? "");
      return {
        h1: text(document.querySelector("h1")),
        task: text(document.querySelector(".fb-task")),
        statusVisible: text(document.querySelector("p.fb-status span:not(.fb-status-icon)")),
        live: text(document.querySelector("span.fb-visually-hidden[role=status]")),
        muted,
        timeLeft: muted.find((m) => / left$/.test(m)) ?? null,
      };
    });
  const minutesShown = (line) => (line === null ? null : Number.parseInt(line, 10));

  // Window and tab driving, from the panel page (it holds the "tabs" permission).
  const openWindow = (url) => page.evaluate((u) => chrome.windows.create({ url: u, focused: true }), url);
  const createTab = (windowId, url) =>
    page.evaluate(([w, u]) => chrome.tabs.create({ windowId: w, url: u, active: true }), [windowId, url]);
  const activateTab = (tabId) => page.evaluate((t) => chrome.tabs.update(t, { active: true }), tabId);
  /** Resolution is coalesced (150 ms) and rate limited (1 s); give it room. */
  const settle = () => sleep(2_000);

  /** Polls the published snapshot until `predicate` holds, or the timeout runs out. */
  const waitForSnapshot = async (predicate, timeoutMs, everyMs = 2_000) => {
    const t0 = Date.now();
    for (;;) {
      const snap = await snapshotOf();
      if (predicate(snap)) return { ok: true, waitedMs: Date.now() - t0, snap };
      if (Date.now() - t0 >= timeoutMs) return { ok: false, waitedMs: Date.now() - t0, snap };
      await sleep(everyMs);
    }
  };
  const statusIs = (want) => (snap) => snap?.session?.status === want;

  // ================================================================ step 1
  // The panel with no session.
  await page
    .waitForFunction(
      (want) => document.querySelector("h1")?.textContent === want,
      { timeout: 5_000 },
      bank["panel.empty.title"],
    )
    .catch(() => undefined);
  const panel1 = await panel();
  const snap1 = await snapshotOf();
  summary.steps.step1 = { h1: panel1.h1, snapshot: snap1 ?? null };
  check(
    "step 1: the panel with no session shows the empty state's heading",
    panel1.h1 === bank["panel.empty.title"],
    panel1.h1,
  );
  // Not `snap1 === undefined || …`: that also passed when no boot snapshot had been
  // published at all, which is a different fact and not the one step 1 is about. The
  // service worker publishes one on start-up, so the key must be there and say "no
  // session"; the panel's own empty-state heading above is what proves it read it.
  check(
    "step 1: a snapshot IS published with no session, and its session is null",
    snap1 !== undefined && snap1?.v === 1 && snap1?.session === null,
    snap1 ?? null,
  );

  // ================================================================ thresholds
  // A direct preferences write, read back through `prefs.get` (INTEGRATION_SPEC §2).
  //
  //  * `driftThresholdSec` 60 is the legal FLOOR (`validate.ts` §prefs rejects less), and
  //    is what makes the run short.
  //  * `recoveryThresholdSec` 45 is deliberately NOT the floor: see "THE DEADLOCK WINDOW"
  //    in the header. The floor of 10 s left the recovery inside the 30 s observe-context
  //    TTL, so the D-062 deadlock path was never reached and the check beside it passed
  //    for the wrong reason.
  //  * `idleThresholdSec` 1800 is written for completeness of the preferences record and
  //    is NOT in effect for this run: `chrome.idle.setDetectionInterval` is called only
  //    from `boot.init` (src/shell/sw.ts), which has already run by the time this write
  //    happens. It mitigates nothing here. What protects the drift steps from a real idle
  //    transition is the `chrome.idle` patch in the header and the ACTIVE_INPUT assertion
  //    at every checkpoint, not this value.
  const prefsBefore = await send("prefs.get", {});
  await page.evaluate(
    async (patch) => {
      const got = await chrome.storage.local.get("prefs");
      await chrome.storage.local.set({ prefs: { ...(got.prefs ?? {}), ...patch } });
    },
    { driftThresholdSec: 60, recoveryThresholdSec: 45, idleThresholdSec: 1800 },
  );
  const prefsAfter = await send("prefs.get", {});
  const prefs = prefsAfter?.data?.prefs;
  summary.steps.prefs = {
    before: {
      drift: prefsBefore?.data?.prefs?.driftThresholdSec,
      recovery: prefsBefore?.data?.prefs?.recoveryThresholdSec,
    },
    after: { drift: prefs?.driftThresholdSec, recovery: prefs?.recoveryThresholdSec, idle: prefs?.idleThresholdSec },
  };
  check(
    "prefs.get reads back the drift floor of 60 s and the 45 s recovery window: a rejected write would fail here",
    prefs?.driftThresholdSec === 60 && prefs?.recoveryThresholdSec === 45,
    summary.steps.prefs,
  );
  if (prefs?.driftThresholdSec !== 60 || prefs?.recoveryThresholdSec !== 45)
    throw new Error("the thresholds were not written: the timed steps below would be measuring other values");
  const DRIFT_MS = prefs.driftThresholdSec * 1_000;
  const RECOVERY_MS = prefs.recoveryThresholdSec * 1_000;
  /** src/shell/observation/context.ts: how long the observe context is cached. */
  const CONTEXT_TTL_MS = 30_000;

  // ================================================================ step 2
  const parsed = await send("parse.intent", { text: SENTENCE });
  const draft = parsed?.data?.draft;
  summary.steps.step2 = { ok: parsed?.ok, draft, warnings: parsed?.data?.warnings };
  check(
    "step 2: parse.intent on a real sentence replies with a draft (label, minutes, mode)",
    parsed?.ok === true &&
      typeof draft?.taskLabel === "string" &&
      draft.taskLabel.length > 0 &&
      draft?.plannedMin === 45 &&
      typeof draft?.mode === "string",
    summary.steps.step2,
  );
  check(
    "step 2: the parser put the site the sentence named on the allowlist",
    Array.isArray(draft?.allowedHosts) && draft.allowedHosts.includes("khanacademy.org"),
    draft?.allowedHosts,
  );

  // The relevant tab is opened BEFORE the session starts, which is the product's central
  // flow (the user is already on the page they mean to work on) and what makes step 4's
  // "exactly one segment" true: the session's first segment is then the relevant page and
  // not the panel's own tab, which classifies EXCLUDED / internal.
  const studyWindow = await openWindow(pageUrl(RELEVANT_HOST, TITLES.relevant));
  const relevantTab = studyWindow?.tabs?.[0]?.id;
  await settle();

  // ================================================================ step 3
  // The parsed draft, plus the one host the parser cannot name: PARSER_SPEC §5.1 accepts a
  // bare domain only when its last label is a known TLD, so no sentence can put a
  // `*.localhost` host on the allowlist, and `*.localhost` is the only kind of host this
  // harness can serve. Everything else in the draft is the parser's own.
  const startDraft = { ...draft, allowedHosts: [...(draft?.allowedHosts ?? []), RELEVANT_HOST] };
  const started = await send("session.start", { draft: startDraft });
  const sessionId = started?.data?.sessionId;
  await settle();
  const snap3 = await snapshotOf();
  const panel3 = await panel();
  summary.steps.step3 = {
    ok: started?.ok,
    sessionId,
    state: snap3?.session?.state,
    attention: snap3?.session?.attention,
    panel: panel3,
  };
  check(
    "step 3: session.start from the panel replies ok with a sessionId (S1)",
    started?.ok === true && typeof sessionId === "string",
    started,
  );
  if (typeof sessionId !== "string") throw new Error("no session: the rest of the script cannot run");
  check("step 3: the snapshot's session is ACTIVE", snap3?.session?.state === "ACTIVE", snap3?.session?.state);
  check(
    "step 3: the panel now shows the session heading and the task the engine stored (S2)",
    panel3.h1 === bank["panel.session.title"] && panel3.task === snap3?.session?.taskLabel,
    { h1: panel3.h1, task: panel3.task, stored: snap3?.session?.taskLabel },
  );
  check(
    "D-035 / the harness patch: the session began with attention ACTIVE_INPUT",
    snap3?.session?.attention === "ACTIVE_INPUT",
    { attention: snap3?.session?.attention, realIdleState: summary.realIdleState },
  );

  const segmentsOf = async () => {
    const stores = await readStores();
    return stores.segments.filter((s) => s.sessionId === sessionId).sort((a, b) => a.seq - b.seq);
  };
  const shortRows = (rows) =>
    rows.map((r) => ({
      seq: r.seq,
      host: r.host,
      class: r.class,
      reason: r.reason,
      attention: r.attention,
      closed: r.end !== undefined,
    }));

  // ================================================================ step 4
  await settle();
  const rows4 = await segmentsOf();
  const snap4 = await snapshotOf();
  const panel4 = await panel();
  summary.steps.step4 = { rows: shortRows(rows4), status: snap4?.session?.status, panel: panel4 };
  check(
    "step 4: sitting on the relevant tab is exactly one segment, RELEVANT / allowed_host (S3)",
    rows4.length === 1 &&
      rows4[0]?.class === "RELEVANT" &&
      rows4[0]?.reason === "allowed_host" &&
      rows4[0]?.host === RELEVANT_HOST,
    summary.steps.step4.rows,
  );
  check("step 4: the snapshot's status is on_task", snap4?.session?.status === "on_task", snap4?.session?.status);
  check(
    "step 4: the panel's status line says so, and the live region stays silent (S2)",
    panel4.statusVisible === bank["status.on_task"] && panel4.live === "",
    { visible: panel4.statusVisible, live: panel4.live },
  );
  summary.steps.classes = { [RELEVANT_HOST]: [rows4[0]?.class, rows4[0]?.reason] };

  // ================================================================ step 5
  const irrelevantTab = await createTab(studyWindow.id, pageUrl(IRRELEVANT_HOST, TITLES.irrelevant));
  const pending = await waitForSnapshot(statusIs("drift_pending"), 15_000, 1_000);
  const panelPending = await panel();
  const rowsPending = await segmentsOf();
  const newest = rowsPending[rowsPending.length - 1];
  summary.steps.step5 = {
    pendingAfterMs: pending.waitedMs,
    pendingReached: pending.ok,
    newestRow: newest === undefined ? null : shortRows([newest])[0],
    panelPending,
  };
  summary.steps.classes[IRRELEVANT_HOST] = [newest?.class, newest?.reason];
  check(
    "step 5: the irrelevant tab really is LIKELY_IRRELEVANT to the classifier (the drift input)",
    newest?.host === IRRELEVANT_HOST && newest?.class === "LIKELY_IRRELEVANT",
    summary.steps.step5.newestRow,
  );
  check("step 5: drift.phase reaches DRIFT_PENDING (S4)", pending.ok === true, summary.steps.step5);
  check(
    "step 5: attention is ACTIVE_INPUT at the DRIFT_PENDING checkpoint, so the accumulator can count",
    pending.snap?.session?.attention === "ACTIVE_INPUT",
    pending.snap?.session?.attention,
  );
  check(
    "step 5: the panel shows the drift-pending row, and does NOT announce it (U2)",
    panelPending.statusVisible === bank["status.drift_pending"] && panelPending.live === "",
    { visible: panelPending.statusVisible, live: panelPending.live },
  );

  // DRIFTED is reached on the evaluation that finds the accumulator at the threshold; the
  // tick is every 30 s (TICK_PERIOD_MIN), so the floor plus one tick period is the honest
  // wait, with room to spare.
  const drifted = await waitForSnapshot(statusIs("drifted"), DRIFT_MS + 120_000, 2_000);
  const panelDrifted = await panel();
  const stateDrifted = await activeState();
  summary.steps.step5.driftedAfterMs = drifted.waitedMs;
  summary.steps.step5.driftedReached = drifted.ok;
  summary.steps.step5.panelDrifted = panelDrifted;
  summary.steps.step5.drift = stateDrifted?.drift;
  summary.steps.step5.attentionAtDrift = drifted.snap?.session?.attention;
  check("step 5: drift.phase reaches DRIFTED past the drift floor (S4)", drifted.ok === true, summary.steps.step5);
  check(
    "step 5: attention stayed ACTIVE_INPUT, so the accumulator was really counting",
    drifted.snap?.session?.attention === "ACTIVE_INPUT",
    drifted.snap?.session?.attention,
  );
  check(
    "step 5: an episode was opened and the accumulator reached the threshold",
    stateDrifted?.drift?.phase === "DRIFTED" &&
      typeof stateDrifted?.drift?.episodeId === "string" &&
      stateDrifted?.drift?.accumulatedMs >= DRIFT_MS &&
      stateDrifted?.driftEpisodes === 1,
    { drift: stateDrifted?.drift, driftEpisodes: stateDrifted?.driftEpisodes },
  );
  check(
    "step 5: the panel's status line changes to the drifted row AND the hidden live region carries its words (S2, §4.8)",
    panelDrifted.statusVisible === bank["status.drifted"] && panelDrifted.live === bank["status.drifted"],
    { visible: panelDrifted.statusVisible, live: panelDrifted.live },
  );

  // ---- D-061 regression: the phase reached the snapshot with NO command to push it ----
  // The published snapshot is read before anything else is sent, so the only thing that
  // can have published it is the tick or observation that moved the phase. A command that
  // the reducer answers with a `PublishSnapshot` is then sent anyway — `session.updateNote`
  // with the objective the session already has, so nothing changes but the publish — and
  // the snapshot is read again. Before D-061 the status only became `drifted` at that
  // second read; if it ever does so again, the note below says exactly what regressed.
  const staleBefore = await snapshotOf();
  check(
    "D-061: the DRIFTED phase reached the published snapshot with no command sent to push it",
    staleBefore?.session?.status === "drifted",
    { status: staleBefore?.session?.status, enginePhase: stateDrifted?.drift?.phase },
  );
  await send("session.updateNote", { objective: staleBefore?.session?.objective ?? "" });
  await settle();
  const staleAfter = await snapshotOf();
  summary.steps.snapshotFreshness = {
    enginePhase: stateDrifted?.drift?.phase,
    statusBeforeAPublishingCommand: staleBefore?.session?.status,
    snapshotAtBefore: staleBefore?.at,
    statusAfterAPublishingCommand: staleAfter?.session?.status,
    snapshotAtAfter: staleAfter?.at,
    panelAfter: (await panel()).statusVisible,
  };
  if (
    summary.steps.snapshotFreshness.statusBeforeAPublishingCommand !==
    summary.steps.snapshotFreshness.statusAfterAPublishingCommand
  ) {
    note(
      "DEFECT (snapshot): the engine's state reached DRIFTED but the published `ui.snapshot` still said " +
        '`on_task`, and the panel still said "On task". Sending one command that the reducer answers with ' +
        "a `PublishSnapshot` made the very same state publish as `drifted`, and the panel then showed " +
        '"Check-in waiting" in both the visible line and the live region. So the snapshot builder, the ' +
        "status mapping and the panel are all correct; what is missing is the publish: " +
        "`observation()` and `tick()` in src/core/session/reducer.ts emit segment effects and " +
        "`presentation(...)` but never `PublishSnapshot`, so a drift phase that moves on an observation " +
        "or a tick reaches no page. And it does not reach the badge either: `presentation()` in " +
        "src/core/session/present.ts has no drift branch at all and badges `ON` for every ACTIVE session, " +
        "so DRIFT_SPEC §1.1 names the panel and the badge as the only visible consequences of DRIFTED " +
        "while in fact NOTHING visible changes.",
    );
  }

  // ================================================================ step 6
  // The tab activate is the LAST tab or window event of the drift steps: everything from
  // here to ON_TASK is driven by the ticks alone, so the observe-context cache this
  // activate warms is never re-warmed, and is stale by the time the recovery runs the
  // title gate. That is the D-062 regression window; it is measured and asserted below.
  const RECOVERY_NOTIFICATION = `fb.recovery.${sessionId}`;
  const tActivate = Date.now();
  await activateTab(relevantTab);
  const recovering = await waitForSnapshot(statusIs("recovering"), 20_000, 1_000);
  const panelRecovering = await panel();
  summary.steps.step6 = { recoveringAfterMs: recovering.waitedMs, recoveringReached: recovering.ok, panelRecovering };
  check("step 6: returning to the relevant tab reaches RECOVERING (S4)", recovering.ok === true, summary.steps.step6);
  check(
    "step 6: attention is still ACTIVE_INPUT at the RECOVERING checkpoint",
    recovering.snap?.session?.attention === "ACTIVE_INPUT",
    recovering.snap?.session?.attention,
  );
  check(
    "step 6: the panel shows the return and announces it (S2, §4.8)",
    panelRecovering.statusVisible === bank["status.recovering"] && panelRecovering.live === bank["status.recovering"],
    { visible: panelRecovering.statusVisible, live: panelRecovering.live },
  );

  // One loop watches both the published status and the recovery notification, and nothing
  // in it touches a tab or a window. `lastAbsentAt` is the last moment the notification was
  // observed NOT to exist, so `lastAbsentAt − tActivate` is a strict LOWER bound on how long
  // after the activate the recovery ran — the honest direction for a check that the window
  // exceeded the cache TTL. Polling can only over-estimate the moment it appeared, which is
  // why the appearance time itself is reported and the bound is what is asserted.
  let notifiedAfterMs = null;
  let lastAbsentAt = tActivate;
  let onTaskAfterMs = null;
  let onTaskSnap = null;
  const recoveryDeadline = Date.now() + RECOVERY_MS + 150_000;
  for (;;) {
    const ids = await swEval(async () => Object.keys(await chrome.notifications.getAll())).catch(() => null);
    const seenNow = Array.isArray(ids) && ids.includes(RECOVERY_NOTIFICATION);
    if (notifiedAfterMs === null) {
      if (seenNow) notifiedAfterMs = Date.now() - tActivate;
      else lastAbsentAt = Date.now();
    }
    if (onTaskAfterMs === null) {
      const snap = await snapshotOf();
      if (snap?.session?.status === "on_task") {
        onTaskAfterMs = Date.now() - tActivate;
        onTaskSnap = snap;
      }
    }
    if ((notifiedAfterMs !== null && onTaskAfterMs !== null) || Date.now() >= recoveryDeadline) break;
    await sleep(3_000);
  }
  const stateRecovered = await activeState();
  const panelOnTask = await panel();
  summary.steps.step6.onTaskAfterMs = onTaskAfterMs;
  summary.steps.step6.onTaskReached = onTaskAfterMs !== null;
  summary.steps.step6.drift = stateRecovered?.drift;
  summary.steps.step6.counters = {
    driftEpisodes: stateRecovered?.driftEpisodes,
    recoveries: stateRecovered?.recoveries,
  };
  summary.steps.step6.recoveryNotification = {
    id: RECOVERY_NOTIFICATION,
    notifiedAfterMs,
    stillAbsentAtMs: lastAbsentAt - tActivate,
    contextTtlMs: CONTEXT_TTL_MS,
    recoveryThresholdMs: RECOVERY_MS,
  };
  check("step 6: RECOVERING → ON_TASK past the recovery threshold (S4)", onTaskAfterMs !== null, summary.steps.step6);
  check(
    "step 6: attention is still ACTIVE_INPUT at the ON_TASK checkpoint",
    onTaskSnap?.session?.attention === "ACTIVE_INPUT",
    onTaskSnap?.session?.attention,
  );
  check(
    "step 6: the panel is back on the on-task row and the live region has gone quiet (S2)",
    panelOnTask.statusVisible === bank["status.on_task"] && panelOnTask.live === "",
    { visible: panelOnTask.statusVisible, live: panelOnTask.live },
  );
  check(
    "step 6: exactly one recovery, one episode, and the episode is closed",
    stateRecovered?.recoveries === 1 &&
      stateRecovered?.driftEpisodes === 1 &&
      stateRecovered?.drift?.phase === "ON_TASK" &&
      stateRecovered?.drift?.episodeId === undefined,
    { drift: stateRecovered?.drift, counters: summary.steps.step6.counters },
  );
  // DRIFT_SPEC §4: the acknowledgement itself. One-sided on its own, but sharp — before
  // D-062 the worker hung in `liveTitle` in front of `deps.show`, so this id never existed.
  check(
    "step 6: the recovery acknowledgement was really shown (its notification exists, by id)",
    notifiedAfterMs !== null,
    summary.steps.step6.recoveryNotification,
  );
  // D-062's regression window, stated as what it proves: the recovery ran more than
  // CONTEXT_TTL_MS after the activate that last warmed the observe-context cache, with no
  // tab or window event in between, so the title gate took the cache MISS — the path that
  // used to re-enter the engine queue and deadlock it. The margin covers the fact that the
  // cache is warmed by the resolve the activate triggers, a little after `tActivate`.
  const windowMs = lastAbsentAt - tActivate;
  check(
    "D-062: the recovery really ran on a COLD observe-context cache (> 30 s after the last tab event)",
    notifiedAfterMs !== null && windowMs >= CONTEXT_TTL_MS + 5_000,
    { windowMs, needsMoreThanMs: CONTEXT_TTL_MS + 5_000, ...summary.steps.step6.recoveryNotification },
  );
  // A little relevant time on the clock, so the summary's focused minutes in step 12 are a
  // real figure and not a rounding artefact.
  await sleep(20_000);
  void irrelevantTab;

  // ================================================================ steps 7 and 8
  // What the service worker itself can still be asked, read before the next command, so a
  // command that is never answered can be told apart from a worker that has stopped
  // answering anything at all.
  summary.steps.swAfterDrift = await swEval(async () => ({
    alarms: (await chrome.alarms.getAll()).map((a) => a.name).sort(),
    notifications: Object.keys(await chrome.notifications.getAll()),
    badge: await chrome.action.getBadgeText({}),
    idlePatchAlive: (await chrome.idle.queryState(60)) === "active",
  })).catch((e) => ({ swEvalFailed: String(e?.message ?? e) }));
  // The patch lives in the worker's memory (see the header), so a service-worker
  // re-evaluation would drop it and Startup would re-read the real `idle` — which in
  // headless Chrome is always `idle`, and would have paused the accumulator part-way
  // through the drift steps. Asserting its survival is what makes the four ACTIVE_INPUT
  // checkpoints above mean "the signal held" rather than "the signal held at first".
  check(
    "the chrome.idle patch survived the whole drift sequence (no SW re-evaluation dropped it)",
    summary.steps.swAfterDrift?.idlePatchAlive === true,
    summary.steps.swAfterDrift,
  );

  // …and whether the engine still answers at all. `prefs.get` is a queued READ: it runs
  // no reducer and writes nothing, so if it cannot be answered while the worker itself
  // is plainly alive above, the engine's serial queue is stuck rather than busy.
  const enginePing = await send("prefs.get", {});
  const engineAlive = enginePing?.ok === true;
  summary.steps.enginePing = {
    reply: enginePing?.ok === true ? "ok" : enginePing,
    serviceWorker: summary.steps.swAfterDrift,
  };
  check(
    "after the drift recovery, the engine still answers a queued read from the panel",
    engineAlive,
    summary.steps.enginePing,
  );

  if (!engineAlive) {
    note(
      "DEFECT (engine): after the drift recovery the engine answers nothing more, while the service " +
        "worker itself is alive (steps.swAfterDrift: alarms, notifications, badge and chrome.idle all " +
        "answer). `prefs.get` is a queued READ with no reducer in it and it times out too, so the serial " +
        "queue in src/shell/engine/engine.ts is stuck, not busy. The one re-entrant call on the recovery " +
        "path is the title gate: ShowRecovery → showRecovery() → liveTitle() → observeContext() → " +
        "observeCache.get() (src/shell/sw.ts:161) → readPrefs → `engine.run(...)`, which is the SAME " +
        "serial queue the effect is already running inside. With the 30 s context-cache TTL expired, that " +
        "is a self-deadlock. Every later command — pause, resume, break, extend, stop — waits forever.",
    );
  }

  const BLOCKED =
    "the engine's serial queue stopped answering after the recovery (see steps.enginePing); the command could not be sent at all, so nothing was asserted";
  if (!engineAlive) {
    for (const s of [
      "step 7: session.pause and the frozen paused clock (S5)",
      "step 8: session.resume closes the pause",
      "step 9: break.start and the frozen break clock (S5, D-055)",
      "step 10: break.end closes the break pause",
      "step 11: session.extend by 5 minutes",
      "step 12: session.stop, the summary and lastSummaryId (S6)",
    ])
      skip(s, BLOCKED);
  }

  /** The committed `SessionRecord`, once step 12 has been able to run. */
  let record = null;
  const panelBeforePause = engineAlive ? await panel() : null;
  const paused = engineAlive ? await send("session.pause", {}) : null;
  if (engineAlive) {
    await settle();
    const snapPaused = await snapshotOf();
    const panelPaused = await panel();
    const frozenPaused = (snapPaused?.session?.endsAt ?? 0) - (snapPaused?.session?.pausedAt ?? 0);
    // Reading `snapshotOf()` twice across the wait would compare a value with itself: by the
    // publish-on-content-change rule (§6) nothing is republished while a clock simply sits
    // stopped, so both reads return the identical stored object, and the comparison would
    // have passed on the broken product too. The wait is therefore followed by a FORCED
    // republish — `session.updateNote` with the objective the session already has, which
    // changes no other snapshot field — and the published `endsAt` is compared across it.
    // With the clock frozen the rebuilt snapshot is byte-identical and the publish is
    // skipped; with `endsAt` published as `at + remaining` it would have moved 20 s on, the
    // key would have differed, and the panel would have watched a stopped clock spend time.
    await sleep(20_000);
    const forcedPause = await send("session.updateNote", { objective: snapPaused?.session?.objective ?? "" });
    await settle();
    const snapPausedLater = await snapshotOf();
    const panelPausedLater = await panel();
    summary.steps.step7 = {
      ok: paused?.ok,
      state: snapPaused?.session?.state,
      pausedAt: snapPaused?.session?.pausedAt,
      endsAt: snapPaused?.session?.endsAt,
      frozenRemainderMs: frozenPaused,
      endsAtAfterForcedRepublish: snapPausedLater?.session?.endsAt,
      pausedAtAfterForcedRepublish: snapPausedLater?.session?.pausedAt,
      publishedAtBefore: snapPaused?.at,
      publishedAtAfter: snapPausedLater?.at,
      timeLeftBefore: panelBeforePause.timeLeft,
      timeLeftPaused: panelPaused.timeLeft,
      timeLeftLater: panelPausedLater.timeLeft,
      statusVisible: panelPaused.statusVisible,
    };
    check(
      "step 7: session.pause from the panel is accepted and the session is PAUSED",
      paused?.ok === true && snapPaused?.session?.state === "PAUSED",
      summary.steps.step7,
    );
    check(
      "step 7: the paused snapshot carries pausedAt, so the panel has the frozen pair to read (S5)",
      typeof snapPaused?.session?.pausedAt === "number" && frozenPaused > 0,
      summary.steps.step7,
    );
    check(
      "step 7: the published endsAt does not move across 20 s of pause AND a forced republish (S5)",
      // The reply is part of the assertion: a refused `session.updateNote` would leave this
      // comparing one stored snapshot with itself, which is the weakness it exists to remove.
      forcedPause?.ok === true &&
        snapPausedLater?.session?.endsAt === snapPaused?.session?.endsAt &&
        snapPausedLater?.session?.pausedAt === snapPaused?.session?.pausedAt,
      summary.steps.step7,
    );
    check(
      "step 7: and what the panel shows is the same words 20 s on — which is what the user sees (S2)",
      panelPaused.timeLeft !== null && panelPaused.timeLeft === panelPausedLater.timeLeft,
      { shown: panelPaused.timeLeft, shownLater: panelPausedLater.timeLeft },
    );
    check(
      "step 7: the panel's status line says Paused (S2)",
      panelPaused.statusVisible === bank["status.paused"],
      panelPaused.statusVisible,
    );

    const resumed = await send("session.resume", {});
    await settle();
    const snapResumed = await snapshotOf();
    const stateResumed = await activeState();
    summary.steps.step8 = {
      ok: resumed?.ok,
      state: snapResumed?.session?.state,
      pauses: stateResumed?.session?.pauses,
      pausedAtPublished: snapResumed?.session?.pausedAt,
    };
    check(
      "step 8: session.resume returns the session to ACTIVE and closes the pause",
      resumed?.ok === true &&
        snapResumed?.session?.state === "ACTIVE" &&
        Array.isArray(stateResumed?.session?.pauses) &&
        stateResumed.session.pauses.length === 1 &&
        stateResumed.session.pauses.every((p) => typeof p.to === "number") &&
        snapResumed?.session?.pausedAt === undefined,
      summary.steps.step8,
    );

    // ================================================================ steps 9 and 10
    // D-060: read from the snapshot, because `BreakView` renders no remaining-time element
    // at all; the break line it DOES render is asserted as well.
    const broke = await send("break.start", { minutes: 5 });
    await settle();
    const snapBreak = await snapshotOf();
    const panelBreak = await panel();
    const frozenBreak = (snapBreak?.session?.endsAt ?? 0) - (snapBreak?.session?.pausedAt ?? 0);
    const breakLineExpected = await page.evaluate(
      ([template, at]) =>
        template.replace(
          "{time}",
          new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(at),
        ),
      [bank["break.started"], snapBreak?.session?.breakEndsAt ?? 0],
    );
    // As in step 7: the wait is followed by a FORCED republish, so the two `endsAt` values
    // being compared are two real publications and not one stored object read twice. This
    // is the half that discriminates. Before D-055, `endsAt()` returned `now + remaining`
    // for ON_BREAK while `remaining` was already frozen, so this rebuild would have carried
    // an `endsAt` 20 s later, the snapshot key would have differed, and it would have been
    // published — which is precisely the "remaining time falls by a minute a minute through
    // a break that is not spending it" fault. (Pre-fix, `pausedAt` was also absent for
    // ON_BREAK, so the sibling check below would have failed too.)
    await sleep(20_000);
    const forcedBreak = await send("session.updateNote", { objective: snapBreak?.session?.objective ?? "" });
    await settle();
    const snapBreakLater = await snapshotOf();
    const panelBreakLater = await panel();
    summary.steps.step9 = {
      ok: broke?.ok,
      state: snapBreak?.session?.state,
      pausedAt: snapBreak?.session?.pausedAt,
      breakEndsAt: snapBreak?.session?.breakEndsAt,
      endsAt: snapBreak?.session?.endsAt,
      frozenRemainderMs: frozenBreak,
      endsAtAfterForcedRepublish: snapBreakLater?.session?.endsAt,
      pausedAtAfterForcedRepublish: snapBreakLater?.session?.pausedAt,
      publishedAtBefore: snapBreak?.at,
      publishedAtAfter: snapBreakLater?.at,
      breakLine: panelBreak.muted.find((m) => m.startsWith(bank["break.started"].split("{")[0])) ?? null,
      breakLineExpected,
      statusVisible: panelBreak.statusVisible,
    };
    check(
      "step 9: break.start from the panel is accepted and the session is ON_BREAK",
      broke?.ok === true && snapBreak?.session?.state === "ON_BREAK",
      summary.steps.step9,
    );
    check(
      "step 9 (D-055): ON_BREAK publishes pausedAt, so the frozen remainder is readable at all (S5)",
      typeof snapBreak?.session?.pausedAt === "number" && frozenBreak > 0,
      summary.steps.step9,
    );
    check(
      "step 9 (D-055): the published endsAt does not move across 20 s of break AND a forced republish (S5)",
      // As in step 7: a refused command would hollow this check out, so its reply is asserted.
      forcedBreak?.ok === true &&
        snapBreakLater?.session?.endsAt === snapBreak?.session?.endsAt &&
        snapBreakLater?.session?.pausedAt === snapBreak?.session?.pausedAt,
      summary.steps.step9,
    );
    check(
      "step 9: the panel renders the break line with the break's own end time, unchanged across the wait (S2)",
      summary.steps.step9.breakLine === breakLineExpected &&
        panelBreak.statusVisible === bank["status.break"] &&
        (panelBreakLater.muted.find((m) => m.startsWith(bank["break.started"].split("{")[0])) ?? null) ===
          breakLineExpected,
      summary.steps.step9,
    );

    const breakEnded = await send("break.end", {});
    await settle();
    const snapAfterBreak = await snapshotOf();
    const stateAfterBreak = await activeState();
    summary.steps.step10 = {
      ok: breakEnded?.ok,
      state: snapAfterBreak?.session?.state,
      pauses: stateAfterBreak?.session?.pauses,
    };
    check(
      "step 10: break.end returns the session to ACTIVE and closes the break pause",
      breakEnded?.ok === true &&
        snapAfterBreak?.session?.state === "ACTIVE" &&
        stateAfterBreak?.session?.pauses?.length === 2 &&
        stateAfterBreak.session.pauses.every((p) => typeof p.to === "number") &&
        stateAfterBreak.session.pauses.some((p) => p.kind === "break") &&
        snapAfterBreak?.session?.pausedAt === undefined,
      summary.steps.step10,
    );

    // ================================================================ step 11
    // D-060: `endsAt` before vs after. An ACTIVE session's `endsAt` is
    // `startedAt + total + Σ closed pauses`, so it does not move with `now`.
    const endsBefore = (await snapshotOf())?.session?.endsAt;
    const extended = await send("session.extend", { minutes: 5 });
    await settle();
    const snapExtended = await snapshotOf();
    const panelExtended = await panel();
    const endsAfter = snapExtended?.session?.endsAt;
    const shownMin = minutesShown(panelExtended.timeLeft);
    const expectMin = Math.ceil((endsAfter - Date.now()) / 60_000);
    summary.steps.step11 = {
      ok: extended?.ok,
      endsBefore,
      endsAfter,
      deltaMs: endsAfter - endsBefore,
      shownMin,
      expectMin,
    };
    check(
      "step 11: session.extend by 5 grows the published endsAt by exactly five minutes",
      extended?.ok === true && Math.abs(endsAfter - endsBefore - 300_000) <= 1_000,
      summary.steps.step11,
    );
    check(
      "step 11: the minutes the panel shows agree with the snapshot it was built from (S2)",
      shownMin !== null && Math.abs(shownMin - expectMin) <= 1,
      summary.steps.step11,
    );

    // ================================================================ step 12
    const stopped = await send("session.stop", {});
    await settle();
    await settle();
    const snapStopped = await snapshotOf();
    const panelStopped = await panel();
    const storesStopped = await readStores();
    const lastSummaryId = snapStopped?.lastSummaryId;
    record = storesStopped.sessions.find((r) => r.id === lastSummaryId) ?? null;
    summary.steps.step12 = {
      ok: stopped?.ok,
      session: snapStopped?.session ?? null,
      lastSummaryId,
      panelH1: panelStopped.h1,
      record:
        record === null
          ? null
          : { id: record.id, endReason: record.endReason, actualMin: record.actualMin, summary: record.summary },
      segmentsLeft: storesStopped.segments.length,
    };
    check(
      "step 12: session.stop leaves the snapshot with no session, and lastSummaryId set (S6)",
      stopped?.ok === true && snapStopped?.session === null && typeof lastSummaryId === "string",
      summary.steps.step12,
    );
    check(
      "step 12: the panel falls back to the empty state (S2)",
      panelStopped.h1 === bank["panel.empty.title"],
      panelStopped.h1,
    );
    check(
      "step 12: the stored summary is this session's, with focused time > 0 and one drift episode (S6)",
      record !== null &&
        record.id === sessionId &&
        record.summary?.focusedMin > 0 &&
        record.summary?.driftEpisodes === 1 &&
        record.summary?.recoveries === 1,
      summary.steps.step12.record,
    );
  }

  // ---- AC-10: the other contexts that exist today ----
  // Every extension page and the offscreen document, so §7 covers each of them in this
  // same run. The offscreen document is created the real way, by the service worker.
  for (const file of ["options.html", "intervention.html"]) {
    const extra = await browser.newPage();
    try {
      await extra.goto(origin + file, { waitUntil: "load", timeout: 15_000 });
      await extra.waitForSelector("h1", { timeout: 5_000 });
    } finally {
      await extra.close();
    }
  }
  const offscreen = await swEval(async () => {
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["AUDIO_PLAYBACK"],
      justification: "Focus Buddy Day 14 integration run",
    });
    const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    return contexts.map((c) => c.documentUrl);
  });
  check(
    "AC-10: the offscreen document was created, so §7 can cover it",
    Array.isArray(offscreen) && offscreen.some((u) => u === `${origin}offscreen.html`),
    offscreen,
  );
  await sleep(500);

  // ================================================================ step 13
  // A privacy scan of every store: no title, no URL path, no port, no query. Hosts are
  // allowed only where the data model allows them, so those three fields are stripped
  // before the host scan: the segment `host`, the summary's `relevantHosts`, and the
  // session's `allowedHosts` — which is not an observation at all but the allowlist the
  // user themselves gave the session, and which `session.active` holds for as long as the
  // session runs.
  const stores13 = await readStores();
  const dump = JSON.stringify(stores13);
  const forbidden = [
    TITLES.relevant,
    TITLES.irrelevant,
    "Linear algebra problem set, chapter",
    SECRET_PATH.slice(1),
    "/p?t=",
    "http://",
    `:${PORT}`,
  ];
  const leaked = forbidden.filter((f) => dump.includes(f));
  const stripped = JSON.stringify(stores13, (key, value) => {
    if (key === "host" || key === "relevantHosts" || key === "allowedHosts") return undefined;
    return value;
  });
  const hostLeaks = [RELEVANT_HOST, IRRELEVANT_HOST].filter((h) => stripped.includes(h));
  summary.steps.step13 = {
    leaked,
    hostLeaks,
    relevantHosts: record?.summary?.relevantHosts ?? null,
    storeKeys: Object.keys(stores13.local).sort(),
  };
  check("step 13: no title, path, query or port from the run appears in any store", leaked.length === 0, leaked);
  check(
    "step 13: no visited host appears anywhere outside the fields the data model allows",
    hostLeaks.length === 0,
    hostLeaks,
  );
  if (record !== null) {
    check(
      "step 13: the relevant host IS recorded where it is allowed, so the scan above is meaningful",
      (record.summary?.relevantHosts ?? []).some((h) => h.host === RELEVANT_HOST),
      record.summary?.relevantHosts,
    );
    check(
      "step 13: once the summary is committed the distracting host is gone (security finding 13)",
      !dump.includes(IRRELEVANT_HOST),
      dump.includes(IRRELEVANT_HOST),
    );
  } else {
    // Without step 12 the segments have not been purged into a summary, so the two
    // checks that are about what SURVIVES a session cannot be made. The host scan above
    // still ran against the segment rows, which is where the hosts legitimately are.
    check(
      "step 13: the hosts we visited ARE in the segment rows, so the scan above is meaningful",
      stores13.segments.some((s) => s.host === RELEVANT_HOST) &&
        stores13.segments.some((s) => s.host === IRRELEVANT_HOST),
      [...new Set(stores13.segments.map((s) => s.host))],
    );
    skip(
      "step 13: what survives the summary (relevantHosts kept, the distracting host dropped)",
      "step 12 could not run, so no summary was committed and nothing was purged",
    );
  }

  check("no page errors in the panel", pageErrors.length === 0, pageErrors);
  check(
    "every command the panel sent was answered by the service worker",
    timedOutCommands.length === 0,
    timedOutCommands,
  );

  // ================================================================ step 14
  const extTargets = [...observed.values()].filter((r) => isExt(r.url));
  summary.observer.contextsObserved = extTargets.map((r) => ({
    type: r.type,
    url: r.url.replace(origin, ""),
    attachedBeforeStart: r.waitingForDebugger,
    requests: r.requests.length,
  }));
  for (const t of extTargets) {
    const n = t.consoleErrors.length + t.exceptions.length + t.logErrors.length;
    if (n)
      fail(
        `${t.url}: ${n} console error(s)/exception(s): ${[...t.consoleErrors, ...t.exceptions, ...t.logErrors].join(" | ")}`,
      );
  }
  const wanted = ["sw.js", "sidepanel.html", "options.html", "intervention.html", "offscreen.html"];
  const seen = new Set(summary.observer.contextsObserved.map((t) => t.url));
  check(
    "step 14: the observer really watched the service worker, every extension page and the offscreen document",
    wanted.every((w) => seen.has(w)),
    { wanted, seen: [...seen] },
  );
  check(
    "step 14 (AC-10): ZERO requests from any extension context to anything but chrome-extension:// and data:",
    summary.external.length === 0,
    summary.external,
  );
  note(
    "AC-10 here covers the service worker, sidepanel.html, options.html, intervention.html and the " +
      "offscreen document, across the whole scripted session. Each of those five is proven to be really " +
      "observable by a positive control of its own — one allowed same-extension request per context, " +
      "asserted against that context's own record (controls.networkObserver) — so silence from any of " +
      "them cannot be a broken observer. The outbound-blocked control is exercised from sidepanel.html " +
      "and from the service worker. The CONTENT-SCRIPT context is NOT covered: no content script exists " +
      "yet (D-058 moved the overlay bundle and the injection wiring to Day 16).",
  );

  // ---- positive controls: a run that observes nothing must FAIL, not pass ----
  phase = "controls";
  const control = await browser.newPage();
  try {
    await control.goto(origin + "sidepanel.html", { waitUntil: "load", timeout: 15_000 });
    const fetchResult = await control.evaluate(async (url) => {
      try {
        await fetch(url);
        return "resolved";
      } catch (e) {
        return `rejected: ${e?.name}`;
      }
    }, `${controlBase}${CONTROL_PATH}?from=page`);
    await sleep(500);
    const pageRecs = [...observed.values()].filter((r) => r.type === "page" && isExt(r.url));
    summary.controls.pageFetch = {
      result: fetchResult,
      observedByCdp: pageRecs.some(
        (r) =>
          r.controlRequests.length > 0 ||
          r.controlFailed.some((f) => f.blockedReason === "csp") ||
          r.controlLogs.some((l) => l.includes(CONTROL_PATH)),
      ),
      serverHits: serverHits.filter((u) => u.includes("from=page")).length,
    };
    check(
      "control: a page fetch to the outside world is blocked and the server sees nothing",
      summary.controls.pageFetch.result !== "resolved" && summary.controls.pageFetch.serverHits === 0,
      summary.controls.pageFetch,
    );
    check(
      "control: that attempt WAS observed, so a silent observer cannot pass this test",
      summary.controls.pageFetch.observedByCdp === true,
      summary.controls.pageFetch,
    );
  } finally {
    await control.close();
  }

  // One allowed same-extension fetch from EVERY context §7 claims to cover, each with its
  // own query string, each asserted against that context's own observation record. Without
  // this, a swallowed `Network.enable` on a context (the `catch` in `onAttached` tolerates
  // one, because not every target type supports every domain) would read as silence from
  // that context rather than as a broken observer — and silence is what AC-10 passes on.
  const probeFor = (name) => `${origin}manifest.json?__fb_observer_probe=${name}`;
  const sawProbeIn = (file, url) =>
    [...observed.values()].some((r) => r.url === `${origin}${file}` && r.requests.includes(url));
  const fetchProbe = (u) => fetch(u).then((r) => r.status);

  // sidepanel.html: the panel page the whole script has been driving.
  await page.evaluate(fetchProbe, probeFor("sidepanel"));
  for (const file of ["options.html", "intervention.html"]) {
    const obsPage = await browser.newPage();
    try {
      await obsPage.goto(origin + file, { waitUntil: "load", timeout: 15_000 });
      await obsPage.evaluate(fetchProbe, probeFor(file.replace(".html", "")));
    } finally {
      await obsPage.close();
    }
  }
  // The offscreen document is not a Page; it is driven through its own CDP session, the
  // same way the service worker is.
  const offscreenTarget = browser.targets().find((t) => t.url() === `${origin}offscreen.html`);
  if (offscreenTarget !== undefined) {
    const offscreenSession = await offscreenTarget.createCDPSession();
    try {
      await offscreenSession.send("Runtime.evaluate", {
        expression: `fetch(${JSON.stringify(probeFor("offscreen"))}).then((r) => r.status)`,
        awaitPromise: true,
        returnByValue: true,
      });
    } finally {
      await offscreenSession.detach().catch(() => undefined);
    }
  }
  await sw.evaluate(fetchProbe, probeFor("sw"));
  await sleep(500);
  summary.controls.networkObserver = {
    "sidepanel.html": sawProbeIn("sidepanel.html", probeFor("sidepanel")),
    "options.html": sawProbeIn("options.html", probeFor("options")),
    "intervention.html": sawProbeIn("intervention.html", probeFor("intervention")),
    "offscreen.html": sawProbeIn("offscreen.html", probeFor("offscreen")),
    "sw.js": sawProbeIn("sw.js", probeFor("sw")),
  };
  check(
    "control: the observer really sees a request from EACH of the five contexts AC-10 covers",
    Object.values(summary.controls.networkObserver).every((v) => v === true),
    summary.controls.networkObserver,
  );

  const swFetch = await sw.evaluate(async (url) => {
    try {
      const r = await fetch(url);
      return `resolved ${r.status}`;
    } catch (e) {
      return `rejected: ${e?.name}`;
    }
  }, `${controlBase}${CONTROL_PATH}?from=sw`);
  await sleep(500);
  const swRec = [...observed.values()].find((r) => r.type === "service_worker" && r.url === `${origin}sw.js`);
  summary.controls.swFetch = {
    result: swFetch,
    observedByCdp:
      !!swRec &&
      (swRec.controlRequests.length > 0 ||
        swRec.controlFailed.length > 0 ||
        swRec.controlLogs.some((l) => l.includes(CONTROL_PATH))),
    serverHits: serverHits.filter((u) => u.includes("from=sw")).length,
  };
  check(
    "control: a service-worker fetch attempt is observed too (its CSP result is ARCH §13 V3, reported not asserted)",
    summary.controls.swFetch.observedByCdp === true,
    summary.controls.swFetch,
  );
} catch (err) {
  fail(`harness: ${err?.message ?? err}`);
} finally {
  await browser?.close().catch(() => undefined);
  await new Promise((resolve) => server.close(resolve));
  rmSync(profile, { recursive: true, force: true });
}

done();
