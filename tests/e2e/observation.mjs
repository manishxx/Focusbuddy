// Day 09 e2e, real Chrome: the activity-observation pipeline (OBSERVATION_SPEC).
//
//   AC-20  A scripted browse with NO session writes nothing AND makes no tab calls.
//          The service worker's own chrome.tabs.query / chrome.windows.getLastFocused /
//          chrome.tabs.get are wrapped with counters first, so this asserts the absence
//          of Chrome calls, not merely the absence of segments.
//   AC-17  Two real windows plus tab switches: every context change produces exactly
//          one segment, always for the focused window's active tab (each step compares
//          the newest segment's host against what chrome.windows.getLastFocused +
//          chrome.tabs.query report at that moment).
//   AC-18  A title flood (50 document.title writes) adds at most one segment; a
//          placeholder title followed by the real title produces two segments (D-031:
//          `current` carries `reason`, so a reason-only change closes the segment).
//   AC-21  A private window: with incognito monitoring off (the default) no event
//          reaches the pipeline, and an all-stores scan finds no private host, title
//          or path anywhere. (Day 10: focus moving to a window the extension cannot
//          see is reported by Chrome as WINDOW_ID_NONE, so attention becomes
//          BROWSER_UNFOCUSED and AC-19 writes a continuation segment for the tab that
//          was already open. It carries nothing from the private tab.)
//
// Plus: the DATA_MODEL v1.5 `current` shape (reason, no obsKey), invariant 2, a
// hash-routed `/#/login` really being excluded in Chrome (Day 09 review fault 1),
// invariant 2, the §9 "no
// RELEVANT / LIKELY_IRRELEVANT on Day 09" default, data.deleteAll (DATA_MODEL §6),
// and a full all-stores privacy scan of every title and path the run visited.
//
// Pages come from a local HTTP server on 127.0.0.1, so nothing leaves the machine.
// Distinct hosts are `a.localhost`, `b.localhost`, …, which Chrome resolves to
// loopback itself, so the pipeline sees real, different hosts.
//
// HEADLESS LIMITS (Chrome 157, verified with a probe before writing this):
//   * There is no window manager, so `chrome.windows.update(id, {focused: true})`
//     does nothing: every window reports `focused: true` and `getLastFocused` keeps
//     returning the most recently created one. Window switches are therefore driven
//     by *creating* and *closing* windows, which do fire windows.onFocusChanged.
//   * An unpacked extension gets no incognito access and there is no CDP or
//     command-line way to grant it, so AC-21's "monitoring on" half cannot be driven
//     here. It is covered by unit tests and still needs a headed manual check.
//
// Builds nothing itself: run `npm run build` first.
// Usage: node tests/e2e/observation.mjs   Env: CHROME_PATH (default: local Google Chrome)
import { createServer } from "node:http";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const root = fileURLToPath(new URL("../../", import.meta.url));
const dist = join(root, "dist");
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const summary = { ok: false, chrome: null, extensionId: null, steps: {}, checks: [], errors: [], notes: [] };
const fail = (msg) => summary.errors.push(msg);
const note = (msg) => summary.notes.push(msg);
const check = (name, pass, detail) => {
  summary.checks.push({ name, pass: !!pass, ...(detail !== undefined && { detail }) });
  if (!pass) fail(`check failed: ${name}`);
};
const done = () => {
  const passed = summary.checks.filter((c) => c.pass).length;
  summary.ok = summary.errors.length === 0 && summary.checks.length > 0 && passed === summary.checks.length;
  console.log(JSON.stringify(summary, null, 2));
  for (const n of summary.notes) console.log(`note: ${n}`);
  for (const c of summary.checks.filter((x) => !x.pass)) console.log(`FAILED: ${c.name}`);
  console.log(`checks: ${passed}/${summary.checks.length}`);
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

// ---- a local page server: /p?t=<title> renders a page with that title ----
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
const pageUrl = (host, title, path = "/p") => `http://${host}:${PORT}${path}?t=${encodeURIComponent(title)}`;

const SECRET_TITLE = "Totally Secret Private Page Title";
const SECRET_PATH = "/zzsecretpathzz";
const PRIVATE_HOST = "private-only.localhost";
const TITLES = {
  a: "Alpha window page",
  b: "Beta window page",
  c: "Gamma tab page",
  noSession: "No session page",
};

const profile = mkdtempSync(join(tmpdir(), "fb-observe-"));
let browser;
try {
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    userDataDir: profile,
    enableExtensions: true,
    protocolTimeout: 30_000,
    args: ["--no-first-run", "--no-default-browser-check"],
  });
  summary.chrome = await browser.version();
  const extId = await browser.installExtension(dist);
  const origin = `chrome-extension://${extId}/`;
  summary.extensionId = extId;
  const isSw = (t) => t.type() === "service_worker" && t.url() === `${origin}sw.js`;
  await browser.waitForTarget(isSw, { timeout: 15_000 });

  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e?.message ?? e)));
  await page.goto(origin + "sidepanel.html", { waitUntil: "load", timeout: 15_000 });

  let seq = 0;
  const send = (type, payload) =>
    page.evaluate((m) => chrome.runtime.sendMessage(m), { v: 1, id: `e2e-${++seq}`, type, payload });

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

  /**
   * Everything in every store, read from an extension page (a trusted context).
   * After `data.deleteAll` the `fb` database is gone, so a plain version-less open
   * recreates it with no object stores; the store list is therefore checked first and
   * the areas are read either way.
   */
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
  const readSegments = async (sessionId) => {
    const s = await readStores();
    return s.segments.filter((x) => x.sessionId === sessionId).sort((a, b) => a.seq - b.seq);
  };

  // Window and tab driving, from the extension page (it holds the "tabs" permission).
  const openWindow = (url) => page.evaluate((u) => chrome.windows.create({ url: u, focused: true }), url);
  const closeWindow = (id) => page.evaluate((i) => chrome.windows.remove(i), id);
  const createTab = (windowId, url) =>
    page.evaluate(([w, u]) => chrome.tabs.create({ windowId: w, url: u, active: true }), [windowId, url]);
  const activateTab = (tabId) => page.evaluate((t) => chrome.tabs.update(t, { active: true }), [tabId].flat()[0]);
  const navigateTab = (tabId, url) => page.evaluate(([t, u]) => chrome.tabs.update(t, { url: u }), [tabId, url]);
  /** What the pipeline should see right now: the focused window's active tab. */
  const focusedActive = () =>
    page.evaluate(async () => {
      const w = await chrome.windows.getLastFocused({ populate: false });
      const [t] = await chrome.tabs.query({ active: true, windowId: w.id });
      const url = t?.url ?? "";
      const host = (url.split("/")[2] ?? "").split(":")[0];
      return { windowId: w.id, tabId: t?.id, url, host };
    });
  /** Resolution is coalesced (150 ms) and rate limited (1 s); give it room. */
  const settle = () => sleep(2_000);

  // ---------------------------------------------------------------- AC-20
  // Counters on the SW's own Chrome calls, installed BEFORE any session exists.
  const patched = await swEval(() => {
    const counts = { tabsQuery: 0, windowsGetLastFocused: 0, tabsGet: 0 };
    globalThis.__fbCounts = counts;
    const q = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = (...a) => {
      counts.tabsQuery += 1;
      return q(...a);
    };
    const g = chrome.windows.getLastFocused.bind(chrome.windows);
    chrome.windows.getLastFocused = (...a) => {
      counts.windowsGetLastFocused += 1;
      return g(...a);
    };
    const tg = chrome.tabs.get.bind(chrome.tabs);
    chrome.tabs.get = (...a) => {
      counts.tabsGet += 1;
      return tg(...a);
    };
    return true;
  });
  check("AC-20: the SW's tab/window calls are instrumented", patched === true);

  const w0 = await openWindow(pageUrl("a.localhost", `${TITLES.noSession} one`));
  const w0Tab = w0?.tabs?.[0]?.id;
  await settle();
  for (const n of ["two", "three"]) {
    if (w0Tab !== undefined) await navigateTab(w0Tab, pageUrl("b.localhost", `${TITLES.noSession} ${n}`));
    await settle();
  }
  const w0b = await openWindow(pageUrl("c.localhost", `${TITLES.noSession} four`));
  await settle();
  const countsNoSession = await swEval(() => ({ ...globalThis.__fbCounts }));
  const storesNoSession = await readStores();
  summary.steps.noSession = { counts: countsNoSession, segments: storesNoSession.segments.length };
  check(
    "AC-20: zero tabs.query / windows.getLastFocused / tabs.get calls with no session",
    countsNoSession.tabsQuery === 0 && countsNoSession.windowsGetLastFocused === 0 && countsNoSession.tabsGet === 0,
    countsNoSession,
  );
  check("AC-20: nothing written to the segments store", storesNoSession.segments.length === 0);
  check("AC-20: no session.active record exists", storesNoSession.local["session.active"] === undefined);
  check(
    "AC-20: no browsed title or host reached any store",
    !JSON.stringify(storesNoSession).includes(TITLES.noSession) &&
      !JSON.stringify(storesNoSession).includes("b.localhost"),
  );
  await closeWindow(w0b.id).catch(() => undefined);
  await closeWindow(w0.id).catch(() => undefined);
  await settle();

  // ---------------------------------------------------------------- start a session
  const startReply = await send("session.start", {
    draft: {
      taskLabel: "Observation e2e",
      objective: "Prove AC-17, AC-18, AC-20, AC-21",
      allowedHosts: ["a.localhost"],
      keywords: ["observation"],
      plannedMin: 60,
    },
  });
  const sessionId = startReply?.data?.sessionId;
  summary.steps.start = { ok: startReply?.ok, sessionId };
  check("session.start replies ok with a sessionId", startReply?.ok === true && typeof sessionId === "string");
  if (typeof sessionId !== "string") throw new Error("no session: the rest cannot run");

  // ---------------------------------------------------------------- AC-17
  // Each step is a context change. After it, the newest segment's host must equal the
  // host of the focused window's active tab, and exactly one segment must be added.
  const steps = [];
  const contextChange = async (name, action) => {
    const before = (await readSegments(sessionId)).length;
    const result = await action();
    await settle();
    const rows = await readSegments(sessionId);
    const expected = await focusedActive();
    steps.push({
      name,
      added: rows.length - before,
      newestHost: rows[rows.length - 1]?.host,
      focusedHost: expected.host,
      focusedWindow: expected.windowId,
    });
    return result;
  };

  const w1 = await contextChange("open window 1 (a.localhost)", () => openWindow(pageUrl("a.localhost", TITLES.a)));
  const w2 = await contextChange("open window 2 (b.localhost)", () => openWindow(pageUrl("b.localhost", TITLES.b)));
  const tabB = w2?.tabs?.[0]?.id;
  await contextChange("new active tab in window 2 (c.localhost)", () =>
    createTab(w2.id, pageUrl("c.localhost", TITLES.c)),
  );
  await contextChange("switch back to the first tab of window 2 (b.localhost)", () => activateTab(tabB));
  await contextChange("close window 2 (focus falls back to window 1)", () => closeWindow(w2.id));
  summary.steps.contextChanges = steps;

  check(
    "AC-17: exactly one segment per context change",
    steps.every((s) => s.added === 1),
    steps,
  );
  check(
    "AC-17: every new segment is the focused window's active tab host",
    steps.every((s) => s.newestHost === s.focusedHost),
    steps,
  );
  const hosts = steps.map((s) => s.newestHost);
  check(
    "AC-17: the hosts follow the switches (a, b, c, b, a)",
    JSON.stringify(hosts) ===
      JSON.stringify(["a.localhost", "b.localhost", "c.localhost", "b.localhost", "a.localhost"]),
    hosts,
  );
  const closedRows = await readSegments(sessionId);
  check(
    "AC-17: every segment but the last is closed with an end ≥ its start",
    closedRows.slice(0, -1).every((s) => typeof s.end === "number" && s.end >= s.start) &&
      closedRows[closedRows.length - 1]?.end === undefined,
    closedRows.map((s) => ({ seq: s.seq, host: s.host, end: s.end })),
  );

  // ---------------------------------------------------------------- AC-18
  // The focused window is window 1 again; drive the flood in its page.
  const w1Tab = w1?.tabs?.[0]?.id;
  const floodPage = (await browser.pages()).find((p) => p.url().startsWith(`http://a.localhost:${PORT}`));
  if (floodPage === undefined) throw new Error("flood page not found");
  const floodBefore = (await readSegments(sessionId)).length;
  await floodPage.evaluate(async () => {
    for (let i = 0; i < 50; i++) {
      document.title = `flood title ${i}`;
      await new Promise((r) => setTimeout(r, 10));
    }
    document.title = "flood title final";
  });
  await settle();
  await settle();
  const afterFlood = await readSegments(sessionId);
  summary.steps.flood = { added: afterFlood.length - floodBefore };
  check(
    "AC-18: 50 title changes added at most one segment (the flood collapses)",
    afterFlood.length - floodBefore <= 1,
    summary.steps.flood,
  );
  check("AC-18: no flood title reached any store", !JSON.stringify(await readStores()).includes("flood title"));

  // A placeholder title (the bare host), then the real title: TWO SEGMENTS.
  // D-031 put `reason` into `current`, and the reducer's same-context rule now compares
  // (tabId, host, class, reason), so the real title closes the placeholder segment and
  // opens a new one. Before D-031 both were UNCERTAIN and the second observation was
  // silently merged, leaving reason `placeholder` on a segment that was no longer one.
  const placeholderBefore = (await readSegments(sessionId)).length;
  await navigateTab(w1Tab, pageUrl("d.localhost", "d.localhost"));
  await settle();
  const afterPlaceholder = await readSegments(sessionId);
  const dPage = (await browser.pages()).find((p) => p.url().startsWith(`http://d.localhost:${PORT}`));
  if (dPage === undefined) throw new Error("placeholder page not found");
  await dPage.evaluate(() => {
    document.title = "Linear algebra, lecture three";
  });
  await settle();
  await settle();
  const afterReal = await readSegments(sessionId);
  summary.steps.placeholderThenReal = {
    placeholderAdded: afterPlaceholder.length - placeholderBefore,
    realAdded: afterReal.length - afterPlaceholder.length,
    lastTwo: afterReal
      .slice(-2)
      .map((x) => ({ seq: x.seq, host: x.host, reason: x.reason, closed: x.end !== undefined })),
  };
  check(
    "AC-18: a placeholder title then the real title are TWO segments (D-031)",
    afterPlaceholder.length - placeholderBefore === 1 && afterReal.length - afterPlaceholder.length === 1,
    summary.steps.placeholderThenReal,
  );
  check(
    "AC-18: the placeholder segment is closed and keeps reason placeholder; the next is classified",
    // Day 11: the real title on a host nobody allowed, with nothing in the vocabulary,
    // is step 9 (CLASSIFIER_SPEC §3). Day 09/10 wrote `unclassified` here.
    afterReal
      .slice(-2)
      .map((x) => x.reason)
      .join(",") === "placeholder,not_allowed_no_match" && typeof afterReal[afterReal.length - 2]?.end === "number",
    summary.steps.placeholderThenReal,
  );
  check(
    "AC-18: the placeholder did not drop the host (time is still accounted)",
    afterReal.slice(-2).every((x) => x.host === "d.localhost"),
    summary.steps.placeholderThenReal,
  );

  // ---- Day 09 review, fault 1: a hash route must not bypass exclusion ----
  const hashBefore = await readSegments(sessionId);
  await navigateTab(w1Tab, pageUrl("f.localhost", "Sign in to f", "/#/login"));
  await settle();
  const hashAfter = await readSegments(sessionId);
  const newest = hashAfter[hashAfter.length - 1];
  summary.steps.hashRoute = {
    added: hashAfter.length - hashBefore.length,
    newest: { host: newest?.host, class: newest?.class, reason: newest?.reason },
  };
  check(
    "fault 1: a hash-routed /#/login is excluded in real Chrome — a segment with NO host",
    hashAfter.length === hashBefore.length + 1 && newest?.host === undefined && newest?.class === "EXCLUDED",
    summary.steps.hashRoute,
  );

  // ---------------------------------------------------------------- AC-21
  const incognitoAllowed = await swEval(() => chrome.extension.isAllowedIncognitoAccess());
  summary.steps.incognitoAllowed = incognitoAllowed;
  const privateBefore = await readSegments(sessionId);
  const privateContext = await browser.createBrowserContext();
  const privatePage = await privateContext.newPage();
  await privatePage.goto(pageUrl(PRIVATE_HOST, SECRET_TITLE, SECRET_PATH), { waitUntil: "load", timeout: 15_000 });
  await settle();
  await privatePage.bringToFront();
  await settle();
  const privateAfter = await readSegments(sessionId);
  const privateStores = await readStores();
  const lastBefore = privateBefore[privateBefore.length - 1];
  const addedByPrivate = privateAfter.slice(privateBefore.length);
  summary.steps.private = {
    added: addedByPrivate.length,
    hostlessSegments: privateAfter.filter((s) => s.host === undefined).length,
    addedRows: addedByPrivate.map((s) => ({ host: s.host, class: s.class, reason: s.reason, attention: s.attention })),
    lastBefore: { host: lastBefore?.host, class: lastBefore?.class, reason: lastBefore?.reason },
  };
  // Day 10: a private window taking focus is a window this extension cannot see, so
  // Chrome reports WINDOW_ID_NONE and attention becomes BROWSER_UNFOCUSED, which writes
  // an attention-boundary segment (AC-19). That row is a continuation of the segment
  // that was already open — same host, class and reason, new attention — and never
  // carries anything from the private tab. Anything else is a real AC-21 bug.
  //
  // D-036 M5(a): the count is asserted explicitly. `addedByPrivate.every(...)` is true
  // of an empty array, so when no row is added at all this check used to pass without
  // examining anything — and whether a row is added depends on the environment's focus
  // behaviour, so the zero case is reported as a skip note instead of a silent pass.
  const continuation = (s) =>
    s.host === lastBefore?.host &&
    s.class === lastBefore?.class &&
    s.reason === lastBefore?.reason &&
    s.attention !== lastBefore?.attention;
  if (addedByPrivate.length === 0) {
    note(
      "AC-21's segment check examined nothing: the private window added no segment at all in this " +
        "run, so there was no row to classify. The all-stores privacy scan below still ran, and it " +
        "is the half that would catch a leak.",
    );
  } else {
    check(
      "AC-21: incognito monitoring is off by default, so a private window produces no CONTEXT segment",
      addedByPrivate.every(continuation),
      summary.steps.private,
    );
  }
  check(
    "AC-21: an all-stores scan finds no private host, title or path anywhere",
    !JSON.stringify(privateStores).includes(PRIVATE_HOST) &&
      !JSON.stringify(privateStores).includes(SECRET_TITLE) &&
      !JSON.stringify(privateStores).includes(SECRET_PATH.slice(1)),
  );
  if (incognitoAllowed !== true) {
    note(
      "AC-21's 'monitoring on' half is NOT proven here: an unpacked extension gets no incognito " +
        "access in this profile and there is no CDP or command-line way to grant it, so the SW " +
        "receives no private-tab events at all. The 'on' path (ephemeral, host-less segments, no " +
        "volatile, no lastRelevant) is covered by the unit tests and needs a headed manual check.",
    );
  }
  await privatePage.close().catch(() => undefined);
  await privateContext.close().catch(() => undefined);

  // ---------------------------------------------------------------- invariants
  const finalSegments = await readSegments(sessionId);
  const allStores = await readStores();
  summary.steps.finalSegments = finalSegments.length;
  const SEGMENT_KEYS = ["sessionId", "seq", "start", "end", "host", "class", "reason", "attention"];
  check(
    "every segment has only the DATA_MODEL §2 keys (no title, url, path or obsKey)",
    finalSegments.every((s) => Object.keys(s).every((k) => SEGMENT_KEYS.includes(k))),
    finalSegments.flatMap((s) => Object.keys(s).filter((k) => !SEGMENT_KEYS.includes(k))),
  );
  check(
    "invariant 2: no EXCLUDED, internal or ephemeral segment carries a host",
    finalSegments.every(
      (s) =>
        s.host === undefined || (s.class !== "EXCLUDED" && !["excluded", "internal", "ephemeral"].includes(s.reason)),
    ),
  );
  // Day 11 (CLASSIFIER_SPEC): the real classifier runs in the built bundle. Day 09's
  // check here was "nothing is RELEVANT or LIKELY_IRRELEVANT", the safe default of a
  // classifier that only knew steps 1-3; its successor is that every verdict is one the
  // Day 11 rules can actually reach, and that the legacy reason is produced by nothing.
  const ALLOWED_E2E_HOST = "a.localhost";
  const unallowed = finalSegments.filter((s) => s.host !== undefined && s.host !== ALLOWED_E2E_HOST);
  check(
    "CLASSIFIER_SPEC §8: no segment carries the legacy reason `unclassified`",
    finalSegments.every((s) => s.reason !== "unclassified"),
    [...new Set(finalSegments.map((s) => s.reason))],
  );
  check(
    "step 5: every segment on the allowed, non-mixed-use host is RELEVANT / allowed_host",
    finalSegments
      .filter((s) => s.host === ALLOWED_E2E_HOST)
      .every((s) => s.class === "RELEVANT" && s.reason === "allowed_host"),
    finalSegments.filter((s) => s.host === ALLOWED_E2E_HOST).map((s) => [s.class, s.reason]),
  );
  check(
    "steps 3 and 9: a host nobody allowed is placeholder, or LIKELY_IRRELEVANT / not_allowed_no_match",
    unallowed.every(
      (s) =>
        (s.class === "UNCERTAIN" && s.reason === "placeholder") ||
        (s.class === "LIKELY_IRRELEVANT" && s.reason === "not_allowed_no_match"),
    ),
    unallowed.map((s) => [s.host, s.class, s.reason]),
  );
  check(
    "segment seqs are 0..n-1 with no gaps",
    finalSegments.every((s, i) => s.seq === i),
  );

  const active = allStores.local["session.active"];
  summary.steps.current = active?.current;
  check(
    "session.active.current has the v1.5 shape: reason present, no obsKey (D-031)",
    active?.current !== undefined &&
      Object.keys(active.current).every((k) =>
        ["segmentSeq", "tabId", "host", "class", "reason", "since"].includes(k),
      ) &&
      typeof active.current.reason === "string",
    active?.current,
  );
  check("D-028: no obsKey anywhere in any store", !JSON.stringify(allStores).includes("obsKey"));

  // The scripted-run scan: every title and path we visited, nowhere in any store.
  const dump = JSON.stringify(allStores);
  const forbidden = [
    TITLES.a,
    TITLES.b,
    TITLES.c,
    TITLES.noSession,
    "Linear algebra",
    "flood title",
    "Sign in to f",
    "f.localhost",
    SECRET_TITLE,
    SECRET_PATH.slice(1),
    PRIVATE_HOST,
    "/p?t=",
    "http://",
    `:${PORT}`,
  ];
  const leaked = forbidden.filter((f) => dump.includes(f));
  check("no title, path, query or URL from the scripted run appears in any store", leaked.length === 0, leaked);
  check(
    "the hosts we browsed ARE stored (so the scan above is meaningful)",
    ["a.localhost", "b.localhost", "c.localhost", "d.localhost"].every((h) => dump.includes(h)),
  );

  const diag = allStores.local["diag.entries"] ?? [];
  summary.steps.diag = diag;
  check(
    "diag holds codes only, matching ^[A-Z][A-Z0-9_]{2,40}$",
    Array.isArray(diag) && diag.every((e) => typeof e.code === "string" && /^[A-Z][A-Z0-9_]{2,40}$/.test(e.code)),
    diag,
  );

  // ------------------------------------------------- review M5: a session start alone
  // The product's central flow: the user is already on the page they mean to work on,
  // starts a task, and fires no further Chrome event. Before the fix that produced no
  // segment at all. The page below is navigated and settled BEFORE the session starts,
  // so the only thing that can open a segment is the start itself.
  await send("session.stop", {});
  await settle();
  await navigateTab(w1Tab, pageUrl("g.localhost", "Start-here page"));
  await settle();
  const countsBeforeStart = await swEval(() => ({ ...globalThis.__fbCounts }));
  const start2 = await send("session.start", {
    draft: {
      taskLabel: "Stay on this page",
      objective: "Prove review M5",
      allowedHosts: ["g.localhost"],
      keywords: ["start"],
      plannedMin: 30,
    },
  });
  const sessionId2 = start2?.data?.sessionId;
  await settle();
  const rowsAfterStart = typeof sessionId2 === "string" ? await readSegments(sessionId2) : [];
  const focusedAtStart = await focusedActive();
  const countsAfterStart = await swEval(() => ({ ...globalThis.__fbCounts }));
  summary.steps.startResolves = {
    sessionId: typeof sessionId2 === "string",
    segments: rowsAfterStart.map((r) => ({ seq: r.seq, host: r.host, reason: r.reason, closed: r.end !== undefined })),
    focusedHost: focusedAtStart.host,
    tabCalls: countsAfterStart.tabsQuery - countsBeforeStart.tabsQuery,
  };
  check(
    "review M5: starting a session with no further events opens ONE segment for the current tab",
    rowsAfterStart.length === 1 &&
      rowsAfterStart[0]?.host === focusedAtStart.host &&
      rowsAfterStart[0]?.end === undefined,
    summary.steps.startResolves,
  );
  check(
    "review M5: the start itself drove the resolve (a tabs.query happened after it)",
    countsAfterStart.tabsQuery > countsBeforeStart.tabsQuery,
    summary.steps.startResolves,
  );

  // ---------------------------------------------------------------- data.deleteAll
  const deleteReply = await send("data.deleteAll", { resetPreferences: false });
  summary.steps.deleteAll = deleteReply;
  check(
    "data.deleteAll replies ok with failed[] and canRevokeHost",
    deleteReply?.ok === true &&
      Array.isArray(deleteReply?.data?.failed) &&
      typeof deleteReply?.data?.canRevokeHost === "boolean",
    deleteReply?.data,
  );
  check("data.deleteAll reports no failed step", (deleteReply?.data?.failed ?? ["?"]).length === 0, deleteReply?.data);
  check(
    "canRevokeHost is false: the optional host permission was never granted",
    deleteReply?.data?.canRevokeHost === false,
  );
  const afterDelete = await readStores();
  summary.steps.afterDelete = {
    segments: afterDelete.segments.length,
    sessions: afterDelete.sessions.length,
    localKeys: Object.keys(afterDelete.local).sort(),
  };
  check(
    "after deleteAll: no segments and no session records",
    afterDelete.segments.length === 0 && afterDelete.sessions.length === 0,
  );
  check("after deleteAll: session.active is gone", afterDelete.local["session.active"] === undefined);
  check("after deleteAll: preferences were kept (resetPreferences false)", afterDelete.local["prefs"] !== undefined);
  const swAfterDelete = await swEval(async () => ({
    alarms: (await chrome.alarms.getAll()).map((a) => a.name).sort(),
    notifications: Object.keys(await chrome.notifications.getAll()),
    badge: await chrome.action.getBadgeText({}),
  }));
  summary.steps.swAfterDelete = swAfterDelete;
  check(
    "after deleteAll: every alarm and notification cleared, badge empty (step 2)",
    swAfterDelete.alarms.length === 0 && swAfterDelete.notifications.length === 0 && swAfterDelete.badge === "",
    swAfterDelete,
  );

  // Observation stops immediately: the gate is off again.
  const countsBefore = await swEval(() => ({ ...globalThis.__fbCounts }));
  await navigateTab(w1Tab, pageUrl("e.localhost", "After delete page"));
  await settle();
  const countsAfter = await swEval(() => ({ ...globalThis.__fbCounts }));
  summary.steps.afterDeleteCounts = { countsBefore, countsAfter };
  check(
    "AC-20 again: after deleteAll the gate is off, so no further tab calls are made",
    countsAfter.tabsQuery === countsBefore.tabsQuery &&
      countsAfter.windowsGetLastFocused === countsBefore.windowsGetLastFocused,
    summary.steps.afterDeleteCounts,
  );
  check("no page errors", pageErrors.length === 0, pageErrors);
} catch (err) {
  fail(`harness: ${err?.message ?? err}`);
} finally {
  await browser?.close().catch(() => undefined);
  await new Promise((resolve) => server.close(resolve));
  rmSync(profile, { recursive: true, force: true });
}

done();
