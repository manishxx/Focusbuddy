// Day 10 e2e, real Chrome: idle and attention (ATTENTION_SPEC, AC-19, FR-M3, D-035).
//
// The deterministic idle test the Day 07 restart test could not give:
//
//   1. Write `prefs.idleThresholdSec = 15` and restart the service worker, so the
//      extension itself re-applies `chrome.idle.setDetectionInterval` from preferences
//      on that evaluation (FR-M3, V5: it has no getter, so it is simply re-set).
//   2. Start a session on a real localhost page and assert, against
//      `chrome.idle.queryState(15)`, that the session stored the signal Chrome reports
//      rather than the "user is here" defaults (D-035): a headless profile that has
//      never received input is ALREADY idle, so this session begins IDLE.
//   3. Raise the threshold to 1,800 s and restart again, so the store is compared with
//      `queryState` at a SECOND threshold — the one the extension itself used.
//   4. AC-19, when the environment gives a transition: the change closed the open
//      segment and opened a new one with the same host, class and reason and the new
//      attention.
//   5. D-035: a pause closes the open row and clears `current`, and the resume opens a
//      new segment for whatever is on screen now.
//
// MEASURED PLATFORM FACT (Chrome 159, this harness; ARCHITECTURE §13 V9 as corrected by
// the architect's own probe): headless `chrome.idle.queryState` answers **`idle` always**
// — at launch, at a 15 s and at an 1,800 s threshold, and after synthesized CDP keyboard
// and mouse input. `onStateChanged` fires **exactly once**, with `idle`, about a second
// after the browser starts (1,006 ms in that probe), and never again; the earlier claim
// here that it "never fires, because there is no transition to report" was wrong on both
// counts. The consequence is unchanged: that one event agrees with what the store already
// holds, so a headless profile cannot exercise an attention CHANGE now that D-035 makes a
// session start from the re-read: before D-035 the only reason this test saw one was the
// mismatch between the "user is here" start defaults and the real `idle`, which is the
// very bug D-035 fixes. The AC-19 transition checks below are therefore written to run
// whenever an environment does deliver a change (a headed machine will) and to be
// reported as skipped when it does not. AC-19's write path is proven deterministically in
// the unit and engine tests, against the real repository; observing it in a real browser
// is owner check M24.
//
// Every assertion compares the store against `chrome.idle.queryState` with the
// threshold the extension itself used — never against an assumption that the machine is
// in use. That assumption is exactly what broke the Day 07 AC-02 test on a reviewer's
// idle machine (review F1), and the opposite assumption would break this one on a
// machine in use. `chrome.idle` reports **system-wide** input: on a machine genuinely in
// use both thresholds answer `active`, the transition checks are reported as skipped (a
// note, not a failure), and every consistency check still runs.
//
// `onStateChanged` fires only on a TRANSITION, so a never-touched profile delivers no
// event at all (measured: none in 90 s while `queryState(15)` said `idle` throughout).
// The bounded wait for it is kept and asserted only when it fires. LOCKED cannot be
// scripted at all and stays owner check M24.
//
// Builds nothing itself: run `npm run build` first.
// Usage: node tests/e2e/attention.mjs   Env: CHROME_PATH (default: local Google Chrome)
import { createServer } from "node:http";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { loadDerivation } from "./derive.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const dist = join(root, "dist");
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** How long to wait for the real onStateChanged after the 15 s detection interval. */
const IDLE_WAIT_MS = Number(process.env.FB_IDLE_WAIT_MS ?? 40_000);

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

/**
 * ATTENTION_SPEC §2: locked > idle > unfocused > active — the real function, built from
 * `src/core/session/attention.ts` (D-036 N4). A mirrored ladder here would ratify
 * whatever the shipped code does, which is exactly how the Day 09 `www.`-stripping bug
 * survived two test suites.
 */
const { deriveAttention } = await loadDerivation();
const derive = (idleState, browserFocused) => deriveAttention({ idleState, browserFocused });

const HOST = "a.localhost";
const TITLE = "Attention test page";
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const title = (url.searchParams.get("t") ?? TITLE).replace(/[<&]/g, "");
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(
    `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><p>a</p></body></html>`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const PORT = server.address().port;
const pageUrl = (host, title) => `http://${host}:${PORT}/p?t=${encodeURIComponent(title)}`;

const profile = mkdtempSync(join(tmpdir(), "fb-attention-"));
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
  const readActive = () =>
    page.evaluate(async () => (await chrome.storage.local.get("session.active"))["session.active"]);
  const readBoot = () => page.evaluate(async () => (await chrome.storage.session.get("diag.boot"))["diag.boot"]);
  const readDiag = () => page.evaluate(async () => (await chrome.storage.local.get("diag"))["diag"]);
  const readSegments = (sessionId) =>
    page.evaluate(
      (id) =>
        new Promise((resolve, reject) => {
          const req = indexedDB.open("fb");
          req.onerror = () => reject(new Error("idb open failed"));
          req.onsuccess = () => {
            const db = req.result;
            if (![...db.objectStoreNames].includes("segments")) {
              db.close();
              resolve([]);
              return;
            }
            const tx = db.transaction(["segments"], "readonly");
            const all = tx.objectStore("segments").getAll();
            tx.oncomplete = () => {
              db.close();
              resolve(all.result.filter((s) => s.sessionId === id).sort((a, b) => a.seq - b.seq));
            };
            tx.onerror = () => reject(new Error("idb tx failed"));
          };
        }),
      sessionId,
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

  /** chrome.idle and the stored state, read together in the SW (review F1). */
  const readPair = (thresholdSec) =>
    swEval(async (sec) => {
      const [idleState, items] = await Promise.all([
        chrome.idle.queryState(sec),
        chrome.storage.local.get("session.active"),
      ]);
      const a = items["session.active"];
      return {
        queried: idleState,
        attention: a?.attention ?? null,
        idleState: a?.idleState ?? null,
        browserFocused: a?.browserFocused ?? null,
        segmentSeq: a?.current?.segmentSeq ?? null,
      };
    }, thresholdSec);

  const cdp = await page.createCDPSession();
  await cdp.send("ServiceWorker.enable");
  const restartSw = async () => {
    const before = await readBoot();
    const stopAt = Date.now();
    await cdp.send("ServiceWorker.stopAllWorkers");
    await sleep(2_000);
    const wake = await send("prefs.get", {});
    const after = await readBoot();
    return { before, after, stopAt, wake };
  };
  const bootProof = (b) => Number.isInteger(b.before?.seq) && b.after?.seq > b.before.seq && b.after?.at > b.stopAt;

  /** Writes one preference straight to storage.local (prefs.update is Day 13). */
  const setThreshold = async (seconds) => {
    const current = (await send("prefs.get", {}))?.data?.prefs;
    await page.evaluate(
      async ([p, sec]) => {
        await chrome.storage.local.set({ prefs: { ...p, idleThresholdSec: sec } });
      },
      [current, seconds],
    );
    const restart = await restartSw();
    const after = (await send("prefs.get", {}))?.data?.prefs;
    return { restart, threshold: after?.idleThresholdSec };
  };

  // ---- 1. prefs.idleThresholdSec = 15, then a real SW restart (FR-M3) ----
  const prefsBefore = (await send("prefs.get", {}))?.data?.prefs;
  check("prefs.get replies with the defaults", prefsBefore?.idleThresholdSec === 300, prefsBefore?.idleThresholdSec);
  const low = await setThreshold(15);
  summary.steps.restartLow = { before: low.restart.before, after: low.restart.after, wake: low.restart.wake?.ok };
  check("the service worker really restarted (boot marker)", bootProof(low.restart), {
    before: low.restart.before,
    after: low.restart.after,
  });
  check("the 15 s threshold survived the restart", low.threshold === 15, low.threshold);
  // V5: setDetectionInterval has no getter, so what is asserted is that the preference
  // the extension re-applies it from really is 15 s on this evaluation, and that the
  // state it stored matches queryState at that same threshold.

  // ---- 2. a session on a real localhost page (D-035: started from the re-read) ----
  const win = await page.evaluate((u) => chrome.windows.create({ url: u, focused: true }), pageUrl(HOST, TITLE));
  await sleep(1_500);
  const queriedAtStart = await swEval((sec) => chrome.idle.queryState(sec), 15);
  const start = await send("session.start", {
    draft: {
      taskLabel: "Attention check",
      objective: "Prove AC-19",
      allowedHosts: [HOST],
      keywords: ["attention"],
      plannedMin: 120,
    },
  });
  const sessionId = start?.data?.sessionId;
  check("session.start replies ok", start?.ok === true && typeof sessionId === "string", start);
  await sleep(2_500);
  const first = await readSegments(sessionId);
  summary.steps.firstSegments = first;
  check(
    "one segment is open for the focused window's active tab",
    first.length === 1 && first[0]?.end === undefined,
    first,
  );
  check("the open segment's host is the page's host", first[0]?.host === HOST, first[0]?.host);
  const startPair = await readPair(15);
  summary.steps.startPair = { ...startPair, queriedAtStart };
  check(
    "D-035: the session stored the idle signal chrome.idle reported at start, not the default",
    startPair.idleState === queriedAtStart,
    { stored: startPair.idleState, queriedAtStart },
  );
  check(
    "the stored attention is the derived value of the stored raw signals",
    startPair.attention === derive(startPair.idleState, startPair.browserFocused),
    startPair,
  );
  check("the open segment's attention is the stored attention", first[0]?.attention === startPair.attention, {
    segment: first[0]?.attention,
    stored: startPair.attention,
  });
  if (queriedAtStart === "idle") {
    check(
      "D-035: a session begun on an already-idle machine is IDLE, never ACTIVE_INPUT",
      startPair.attention === "IDLE" && first[0]?.attention === "IDLE",
      { attention: startPair.attention, segment: first[0]?.attention },
    );
  } else {
    note(
      `chrome.idle reported "${queriedAtStart}" at session start, so this machine is in use and the ` +
        "D-035 'already idle at start' case could not be exercised; the comparison against queryState ran.",
    );
  }

  // ---- 3. no input: the bounded wait for a real onStateChanged ----
  // The listener is installed in the SW so the event itself is observed, not merely its
  // effect. If the worker is stopped meanwhile the record is lost; the stored state is
  // then the evidence, and the note says so.
  await swEval(() => {
    globalThis.__fbIdleEvents = [];
    chrome.idle.onStateChanged.addListener((state) => {
      globalThis.__fbIdleEvents.push({ state, at: Date.now() });
    });
    return true;
  });
  const waitStart = Date.now();
  let events = [];
  let viaEvent = null;
  while (Date.now() - waitStart < IDLE_WAIT_MS) {
    await sleep(3_000);
    const seen = await swEval(() => globalThis.__fbIdleEvents ?? null);
    if (Array.isArray(seen)) events = seen;
    const active = await readActive();
    if (active?.attention !== undefined && active.attention !== startPair.attention) {
      viaEvent = active;
      break;
    }
  }
  const waitedMs = Date.now() - waitStart;
  summary.steps.idleWait = { waitedMs, events, attentionAfter: viaEvent?.attention ?? null };
  if (viaEvent !== null) {
    check(
      "a real onStateChanged arrived far inside the 300 s default, so the 15 s interval was applied",
      waitedMs < 300_000,
      { waitedMs, events },
    );
    check(
      "the attention it produced is the derived value of the raw signals it stored",
      viaEvent.attention === derive(viaEvent.idleState, viaEvent.browserFocused),
      viaEvent,
    );
  } else {
    note(
      `no chrome.idle.onStateChanged within ${waitedMs} ms. It fires on a TRANSITION, and in a ` +
        "headless profile the one transition there will ever be — to `idle`, about a second after " +
        "launch (ARCHITECTURE §13 V9) — has already happened before this listener is installed, " +
        "and it agrees with the state the store already holds. Step 4 is what makes the comparison " +
        "deterministic.",
    );
  }

  // ---- 4. a second threshold: the store is compared with queryState at both ----
  const attentionBefore = (await readActive())?.attention;
  const segmentsBefore = await readSegments(sessionId);
  const high = await setThreshold(1_800);
  summary.steps.restartHigh = { before: high.restart.before, after: high.restart.after, wake: high.restart.wake?.ok };
  check("the service worker restarted again (boot marker)", bootProof(high.restart), {
    before: high.restart.before,
    after: high.restart.after,
  });
  check("the 1,800 s threshold survived the restart", high.threshold === 1_800, high.threshold);
  // prefs.get is queued behind Startup, so reconciliation has finished when it replied.
  let pair = await readPair(1_800);
  // A mismatch is tolerated only if a second read 1 s later agrees (a real idle
  // transition racing the first read), exactly as the Day 07 test does.
  if (pair.idleState !== pair.queried) {
    await sleep(1_000);
    const second = await readPair(1_800);
    summary.steps.secondRead = second;
    if (second.idleState === second.queried) pair = second;
  }
  summary.steps.pairAfterRestart = pair;
  // THE assertion, in both directions: the store against chrome.idle, with the very
  // threshold the extension used, never against an assumption about the machine.
  check(
    "after the re-read the stored raw idle signal IS chrome.idle.queryState(1800)",
    pair.idleState === pair.queried,
    pair,
  );
  check(
    "stored attention equals derive(stored idleState, stored browserFocused)",
    pair.attention === derive(pair.idleState, pair.browserFocused),
    pair,
  );
  check(
    "the stored focus signal agrees with chrome.windows.getLastFocused",
    pair.browserFocused ===
      (await swEval(async () => (await chrome.windows.getLastFocused({ populate: false })).focused)),
    pair.browserFocused,
  );

  const changed = pair.attention !== attentionBefore;
  summary.steps.attentionChange = { before: attentionBefore, after: pair.attention, changed };
  if (!changed) {
    note(
      `both thresholds reported the same state (${pair.queried}), so there was no attention change to ` +
        "record and the AC-19 transition checks were skipped. On a machine in use that is the correct " +
        "outcome, and the consistency checks above still ran.",
    );
  } else {
    // ---- 5. AC-19: the change closed one segment and opened the next ----
    const after = await readSegments(sessionId);
    summary.steps.segmentsAfterChange = after;
    const previous = after[after.length - 2];
    const opened = after[after.length - 1];
    check("AC-19: the attention change added a segment", after.length === segmentsBefore.length + 1, {
      before: segmentsBefore.length,
      after: after.length,
    });
    check("AC-19: the previous segment is closed", typeof previous?.end === "number", previous);
    check(
      "AC-19: the new segment carries the new attention and is open",
      opened?.attention === pair.attention && opened?.end === undefined,
      opened,
    );
    check(
      "AC-19: host, class and reason are unchanged across the attention boundary",
      opened?.host === previous?.host && opened?.class === previous?.class && opened?.reason === previous?.reason,
      { previous, opened },
    );
    check(
      "AC-19: the segments meet end-to-start, so no time is lost or double counted",
      previous?.end === opened?.start,
      { end: previous?.end, start: opened?.start },
    );
    check(
      "the two attentions really differ in the store (Day 12's summary can separate them)",
      previous?.attention !== opened?.attention,
      after.map((x) => x.attention),
    );
    check("session.active.current names the newly opened segment", pair.segmentSeq === opened?.seq, {
      current: pair.segmentSeq,
      opened: opened?.seq,
    });
  }

  // ---- 6. D-035: a pause closes the open row; the resume opens a new one ----
  const beforePause = await readSegments(sessionId);
  const pauseReply = await send("session.pause", {});
  check("session.pause replies ok", pauseReply?.ok === true, pauseReply);
  await sleep(1_000);
  const pausedActive = await readActive();
  const pausedSegments = await readSegments(sessionId);
  summary.steps.pause = {
    state: pausedActive?.session?.state,
    current: pausedActive?.current ?? null,
    segments: pausedSegments,
  };
  check("the session is PAUSED", pausedActive?.session?.state === "PAUSED", pausedActive?.session?.state);
  check("D-035: `current` is cleared by the pause", pausedActive?.current === undefined, pausedActive?.current);
  check(
    "D-035: no segment is left open across the pause",
    pausedSegments.length === beforePause.length && pausedSegments.every((x) => typeof x.end === "number"),
    pausedSegments,
  );
  const resumeReply = await send("session.resume", {});
  check("session.resume replies ok", resumeReply?.ok === true, resumeReply);
  await sleep(2_500);
  const resumedSegments = await readSegments(sessionId);
  const resumedActive = await readActive();
  summary.steps.resume = { segments: resumedSegments.length, current: resumedActive?.current ?? null };
  check(
    "D-035: the resume resolves once and opens a NEW segment for the page on screen",
    resumedSegments.length === pausedSegments.length + 1 &&
      resumedSegments[resumedSegments.length - 1]?.end === undefined &&
      resumedSegments[resumedSegments.length - 1]?.host === HOST,
    resumedSegments[resumedSegments.length - 1],
  );
  check(
    "the new segment starts at or after the pause ended",
    (resumedSegments[resumedSegments.length - 1]?.start ?? 0) >= (pausedSegments[pausedSegments.length - 1]?.end ?? 0),
    {
      start: resumedSegments[resumedSegments.length - 1]?.start,
      end: pausedSegments[pausedSegments.length - 1]?.end,
    },
  );

  // ---- 6. privacy and hygiene ----
  const activeFinal = await readActive();
  summary.steps.activeFinal = activeFinal;
  check(
    "session.active has the v1.6 raw signals",
    ["active", "idle", "locked"].includes(activeFinal?.idleState) && typeof activeFinal?.browserFocused === "boolean",
    { idleState: activeFinal?.idleState, browserFocused: activeFinal?.browserFocused },
  );
  const allSegments = await readSegments(sessionId);
  const SEGMENT_KEYS = ["sessionId", "seq", "start", "end", "host", "class", "reason", "attention"];
  check(
    "every segment has only the DATA_MODEL §2 keys",
    allSegments.every((s) => Object.keys(s).every((k) => SEGMENT_KEYS.includes(k))),
    allSegments.flatMap((s) => Object.keys(s).filter((k) => !SEGMENT_KEYS.includes(k))),
  );
  const dump = JSON.stringify({ activeFinal, allSegments, diag: await readDiag() });
  check("no title and no path reached any store", !dump.includes(TITLE) && !dump.includes('"/p"'), null);
  const diag = (await readDiag()) ?? [];
  check(
    "diag holds codes only, in the ARCHITECTURE §10 shape",
    Array.isArray(diag) && diag.every((e) => /^[A-Z][A-Z0-9_]{2,40}$/.test(e?.code ?? "")),
    diag,
  );
  check("no page error in the extension page", pageErrors.length === 0, pageErrors);

  const stop = await send("session.stop", {});
  check("session.stop replies ok", stop?.ok === true, stop);
  await page.evaluate((id) => chrome.windows.remove(id), win.id).catch(() => undefined);
} catch (error) {
  fail(`threw: ${String(error?.stack ?? error)}`);
} finally {
  await browser?.close().catch(() => undefined);
  server.close();
  rmSync(profile, { recursive: true, force: true });
}
done();
