// Day 16 e2e, real Chrome: the Strict overlay (OVERLAY_SPEC v1.1 §8, FR-I6, AC-05, AC-24).
//
// Everything the overlay does had been proved against fakes and jsdom and **nothing had
// run in a browser** (D-100). Four of §8's bullets were unmet and §8 calls three of them
// blocking. This file is those bullets, in a real Chrome, with the real built
// `dist/overlay.js` inside real pages served over real http.
//
// WHAT EACH PART PROVES, and what a BROKEN product would do instead:
//
//   §8.9 / D-095  THE LOAD-BEARING ASSUMPTION, and the reason this file exists.
//      The two injection calls share an isolated world but not a scope. Every channel
//      that rides the shared DOM — a CustomEvent's `detail`, a data attribute,
//      postMessage — hands the page the nonce, so the overlay uses a write-only,
//      non-enumerable **setter named `fbOverlayConfig` on `document`**, on the assumption
//      that DOM expandos are per-world in Chrome. Nobody had measured it. If it is false
//      the nonce is readable by any page the overlay is injected into and the whole
//      channel has to be redesigned. Asserted here from page script, in the MAIN world,
//      by `in`, by a read, by `getOwnPropertyDescriptor`, by `Reflect.ownKeys` and by
//      `for…in`, plus a sweep of everything else the page can reach for the nonce string.
//      Broken: any one of those five seeing the property, or the nonce turning up in the
//      DOM, in `window`, or in web storage.
//      The control that stops this passing for the wrong reason: the same reader sees an
//      expando the page sets **itself**, and the isolated world cannot see that one — so
//      a reader that simply cannot read `document` fails instead of reporting isolation.
//
//   §8.4  A SYNTHETIC CLICK IS IGNORED (T8). The unit tests cannot prove this and say so:
//      jsdom cannot produce a trusted event by any route, so their *accepting* half calls
//      the handler directly with an event object the test wrote. Here a page-dispatched
//      `element.click()`, a constructed `MouseEvent` and a dispatched key event are each
//      fired at the real overlay and **nothing is sent** — and then, in the same run and
//      at the same button, CDP `Input.dispatchMouseEvent` delivers a genuinely trusted
//      click and the response IS sent. Without that pairing a dead button passes.
//
//   §8.6  AC-10 FOR THE CONTENT-SCRIPT CONTEXT. F-024 has read "the CONTENT-SCRIPT
//      context is NOT covered: no content script exists" since Day 14. The network of the
//      page the overlay lives in — which is where a content-script request appears — is
//      observed for the whole life of an overlay, with `Network.enable` sent before the
//      overlay is injected, and nothing but the document itself is seen. **With its
//      positive control**: the harness causes a `fetch` from inside that same isolated
//      world and the observer catches it, and the local server sees the hit, so a sweep
//      that observes nothing because it was wired up wrong cannot pass as a clean sweep.
//      Day 14 and Day 15 both show an observer asserting absence is worthless without it.
//
//   §8.1  AC-05 BY A REAL SEQUENCE. A Strict session, the overlay switched on and the host
//      permission held, drifting to level 3 on a real page: the overlay appears, the
//      countdown shows the **configured** seconds, a button clicked during the countdown
//      is acted on, at zero the line becomes `overlay.countdownDone` and the overlay
//      stays up (D-092), and Escape dismisses it. The content half of those four is
//      driven on the rig (below); the delivery half — that a level-3 decision really puts
//      this overlay on the drifted page and records `deliveredVia: ["…","overlay"]`
//      (D-088/D-093) — is driven through the product in session S.
//
//   §8.5 / T9  THE NAVIGATION RACE. Measured twice: as a browser fact (call 2 aimed at
//      call 1's `documentId` after a navigation), and through the product, with the
//      harness navigating the tab **between the two injection calls** from inside a
//      wrapper on `chrome.scripting.executeScript`. The intervention must become
//      `dismissed`, exactly once, with no `overlay.pending` left behind.
//
//   §8.2 / AC-24  THE CLAMP PATH, which is the ordinary path. A Strict session whose
//      overlay channel is absent still delivers its notification, spends the cap, and the
//      rung-3 decision clamps to the highest deliverable level with `clampedFrom: 3`
//      (observable while `pending` stands, which is the only place a decision is
//      persisted). The notice is `overlay_disabled` (D-101/D-102/D-115) and is raised
//      once per session.
//
// DAY 17 RETARGET (D-116), because four of this file's contracts changed under it and the
// change was the architect's to make, not this author's:
//   * `"sound"` is in the deliverable channel set for the first time since Day 03, so
//     Strict's ladder has no hole. Session S is therefore told **nothing** at session start
//     — the sixth named skip of the Day 16 run, now a real check — and its rung-2 repeat is
//     **delivered at level 2** instead of clamping. Its records read 1, 2, 3.
//   * Session Q's rung-3 clamp now lands on **level 2**, not on the floor: the overlay is
//     off but the sound is on, so `highestDeliverableLevel` has somewhere to land.
//   * The Day 16 sound notice is RETIRED (D-114) — its code is named nowhere in this
//     file any more, deliberately — and replaced by
//     `sound_disabled`, which may only be raised when the preference really is off — so
//     session D exists, with `prefs.sound.enabled` written false and read back inside the
//     worker, and it is also the positive control for session S's silence.
//   * The notice arrives EARLIER for a sound-off user (D-117): the session-start gate asks
//     "is any rung undeliverable", not "is the top rung unreachable", so session D is told
//     before its first check-in rather than after one has arrived without its sound. The
//     timing is asserted (`sessionCount === 0`), not described.
//
//   §7.1  WHETHER A HOSTILE PAGE CAN OBSTRUCT IT. Day 05 measured that a max-`z-index`
//      page element cannot cover it; that is re-measured here by hit test **and** by a
//      trusted click through the cover. The unmeasured parts were an ancestor
//      `filter`/`opacity` on `<html>` and the `<dialog>` contention fallback. See the
//      findings at the end of this header: the real hole is page *script* removing the
//      element, which SECURITY T17/T18 accept as residual and which nothing here claims
//      to cover.
//
// HARNESS VARIANCES, all reported, none hidden:
//
//   1. **A VARIANT BUILD whose optional host permissions are granted at install.**
//      `permissions.request` needs a user gesture and shows Chrome's own dialog, which no
//      test can drive (OVERLAY_SPEC §7.2 — owner check, and it stays one). So `dist/` is
//      copied and the copy's manifest gains `host_permissions` with the **same two
//      patterns** the real manifest already declares as optional; `optional_host_permissions`
//      is left in place, so `permissions.contains`, the delete-all `canRevokeHost` path and
//      `permissions.onRemoved` all still see what they see in the real build. Nothing else
//      in the copy differs — `sw.js` and `overlay.js` are the real built files, byte for
//      byte. This is FEASIBILITY item 13's technique ("a variant build with host_permissions
//      granted at install"), named here rather than implied. The grant is **asserted**
//      through `chrome.permissions.contains` before anything depends on it.
//
//   2. **THE RIG.** §8.4, §8.9, §7.1, the content half of §8.1 and §8.6's sweep need many
//      overlays, and a real level-3 delivery costs three check-ins and the Strict cooldown
//      floor of three minutes between each (`src/core/policy/alert.ts` enforces that floor
//      itself; no preference can go under it), so the hourly ceiling of six deliveries
//      (`HARD_MAX_PER_HOUR`, also not a preference) caps a one-hour run at six. The rig
//      therefore mounts the **real built `overlay.js`** by the product's own two-call
//      protocol — `executeScript({files})` then an assignment to `document.fbOverlayConfig`,
//      both ISOLATED, both through `chrome.scripting` — with labels read from the real
//      message bank and a harness-minted nonce. What the rig does NOT prove is that the
//      product decides to do this; that is session S's job, and the two are reported apart.
//
//   3. **A `chrome.runtime.sendMessage` RECORDER** in the isolated world, installed before
//      `overlay.js` and calling through to the real worker. The overlay reads
//      `chrome.runtime.sendMessage` at call time, so this records every envelope it really
//      sends. It is how "nothing is recorded" for a synthetic click is measured as
//      *nothing was sent*, rather than as a reply that happened to be refused.
//
//   4. **THE IDLE PATCH** (D-063), exactly as `tests/e2e/alerts.mjs` documents it: headless
//      Chrome answers `idle`, DRIFT_SPEC §2 / D-006 pause the accumulator for any attention
//      other than ACTIVE_INPUT, so no drift could be driven at all. ACTIVE_INPUT is supplied
//      on **both** paths the shell reads it from — `queryState` patched and `onStateChanged`
//      dispatched — re-applied before each `session.start`, on an interval for the length of
//      the run, and immediately after a worker restart. Attention is asserted to be
//      ACTIVE_INPUT at each drift checkpoint, so a signal that stopped being supplied fails
//      the run instead of quietly measuring nothing.
//
//   5. **A `chrome.notifications.create` WRAPPER** — called through, never replaced — which
//      records what Chrome was really asked to show (`getAll()` carries no content), and in
//      session Q delays the `fb.alert.*` create so that the `pending` record carrying
//      `clampedFrom` can be read before `confirm` settles it.
//
//   6. **A `chrome.scripting.executeScript` WRAPPER** in session N only, which navigates the
//      tab after call 1 and before returning, to open T9's window deliberately instead of
//      waiting for it to happen.
//
// NO TIME STUBBING INSIDE THE EXTENSION. The clock, the classifier, the reducer, the drift
// arithmetic, the cooldown arithmetic and the countdown's own `setInterval` are all real.
// The run is short only because the preferences are written to their legal floors and read
// back through `prefs.get`, so a rejected write fails the run instead of silently leaving a
// default in place.
//
// Pages come from a local HTTP server on 127.0.0.1 with `*.localhost` hosts, which Chrome
// resolves to loopback itself, so nothing leaves the machine.
//
// Builds nothing itself: run `npm run build` first.
// Usage: node tests/e2e/overlay.mjs   Env: CHROME_PATH (default: local Google Chrome)
import { createServer } from "node:http";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const root = fileURLToPath(new URL("../../", import.meta.url));
const dist = join(root, "dist");
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bank = JSON.parse(readFileSync(join(root, "src/core/messages/messages.json"), "utf8")).messages;
const hash = (v) => createHash("sha256").update(String(v)).digest("hex").slice(0, 16);

const summary = {
  ok: false,
  chrome: null,
  extensionId: null,
  variantBuild: null,
  realIdleState: null,
  idleSignal: null,
  expando: null,
  steps: {},
  controls: {},
  findings: [],
  checks: [],
  skips: [],
  errors: [],
  notes: [],
};
const fail = (msg) => summary.errors.push(msg);
const note = (msg) => summary.notes.push(msg);
const finding = (msg) => summary.findings.push(msg);
const check = (name, pass, detail) => {
  summary.checks.push({ name, pass: !!pass, ...(detail !== undefined && { detail }) });
  if (!pass) fail(`check failed: ${name}`);
  console.error(`${pass ? "ok  " : "FAIL"}  ${name}`);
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
  for (const f of summary.findings) console.log(`FINDING: ${f}`);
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

// ---- variance 1: the variant build (see the header) --------------------------------
const variant = mkdtempSync(join(tmpdir(), "fb-overlay-dist-"));
cpSync(dist, variant, { recursive: true });
{
  const manifest = JSON.parse(readFileSync(join(variant, "manifest.json"), "utf8"));
  const optional = [...(manifest.optional_host_permissions ?? [])];
  manifest.host_permissions = optional;
  writeFileSync(join(variant, "manifest.json"), JSON.stringify(manifest, null, 2));
  summary.variantBuild = {
    from: dist,
    change: "optional_host_permissions copied into host_permissions, so they are granted at install",
    patterns: optional,
    optionalKept: (manifest.optional_host_permissions ?? []).length === optional.length,
    swUnchanged: hash(readFileSync(join(dist, "sw.js"))) === hash(readFileSync(join(variant, "sw.js"))),
    overlayUnchanged: hash(readFileSync(join(dist, "overlay.js"))) === hash(readFileSync(join(variant, "overlay.js"))),
  };
}

// ---- the pages ----------------------------------------------------------------------
// Day 14's sentence and titles: `study.localhost` is RELEVANT / allowed_host and
// `shop.localhost` shares no word with the task's vocabulary, so it is LIKELY_IRRELEVANT.
// Both verdicts are asserted below rather than assumed.
const SENTENCE = "finish my linear algebra problem set in 45 minutes using khanacademy.org";
const RELEVANT_HOST = "study.localhost";
const IRRELEVANT_HOST = "shop.localhost";
/** A fresh host per rig page, so `tabIdFor` can never pick the wrong tab. */
let rigSeq = 0;
const nextRigHost = () => `rig${++rigSeq}.localhost`;
const RACE_HOST = "race.localhost";
const TITLES = {
  relevant: "Linear algebra problem set, chapter three",
  irrelevant: "Best gaming chairs 2026 deals",
  rig: "A page the overlay has to live inside",
};
/** The AC-10 control's own path, so a control request can never be mistaken for a real one. */
const CONTROL_PATH = "/__fb_overlay_control";
const serverHits = [];

const server = createServer((req, res) => {
  serverHits.push(req.url);
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname === CONTROL_PATH) {
    res.writeHead(200, { "content-type": "text/plain", "cache-control": "no-store" });
    res.end("control");
    return;
  }
  const title = (url.searchParams.get("t") ?? "Untitled test page").replace(/[<&]/g, "");
  // `hostile` builds the §7.1 pages. Nothing here is a fixture the product knows about:
  // each is ordinary page CSS or page script of the kind any site can write.
  const hostile = url.searchParams.get("hostile") ?? "";
  const css =
    hostile === "filter"
      ? "html { filter: opacity(0) grayscale(1); }"
      : hostile === "opacity"
        ? "html { opacity: 0.001; }"
        : "";
  const cover =
    hostile === "cover" || hostile === "modal"
      ? `<div id="cover" style="position:fixed;inset:0;z-index:2147483647;background:#c00"></div>`
      : "";
  const modal = hostile === "modal" ? `<dialog id="pagemodal">page modal</dialog>` : "";
  const script = hostile === "modal" ? `<script>document.getElementById('pagemodal').showModal();</script>` : "";
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(
    `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>${css}</style></head>` +
      `<body><h1>t</h1>${cover}${modal}${script}</body></html>`,
  );
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const PORT = server.address().port;

const pageUrl = (host, title, extra = "") =>
  `http://${host}:${PORT}/page?t=${encodeURIComponent(title)}${extra === "" ? "" : `&hostile=${extra}`}`;

/** Every string the overlay renders, from the real bank — the shell resolves exactly these. */
const RIG_LABELS = {
  title: bank["overlay.title.generic"],
  body: bank["overlay.body"],
  countdown: bank["overlay.countdown"],
  countdownDone: bank["overlay.countdownDone"],
  back: bank["action.back"],
  continueAnyway: bank["action.continueAnyway"],
  takeBreak: bank["action.break"],
  mute: bank["action.mute"],
  stop: bank["action.stop"],
  breakChooser: bank["overlay.breakChooser"],
  muteChooser: bank["overlay.muteChooser"],
  breakOptions: [5, 10, 15].map((minutes) => ({ minutes, label: bank["label.minutes"].replace("{minutes}", minutes) })),
  muteOptions: [15, 60].map((minutes) => ({ minutes, label: bank["label.minutes"].replace("{minutes}", minutes) })),
  stopConfirm: bank["stop.confirm"],
  stopConfirmAction: bank["action.stop"],
  keepGoing: bank["stop.keepGoing"],
  cancel: bank["label.cancel"],
};
/** The nonce the rig mints. A real one never leaves `storage.session`; this one is swept for. */
const RIG_NONCE = "fb-e2e-rig-nonce-7F3A91C4D28E";
const RIG_COUNTDOWN = 7; // deliberately NOT the default 5, so "the configured seconds" means something

const profile = mkdtempSync(join(tmpdir(), "fb-overlay-"));
let browser;
let pinTimer;
try {
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    userDataDir: profile,
    enableExtensions: true,
    protocolTimeout: 180_000,
    args: ["--no-first-run", "--no-default-browser-check"],
  });
  summary.chrome = await browser.version();
  const extId = await browser.installExtension(variant);
  const origin = `chrome-extension://${extId}/`;
  summary.extensionId = extId;
  const isSw = (t) => t.type() === "service_worker" && t.url() === `${origin}sw.js`;

  /** Evaluates an expression inside the service worker through a short-lived CDP session. */
  const swEvalRaw = async (expression) => {
    const target = await browser.waitForTarget(isSw, { timeout: 15_000 });
    const session = await target.createCDPSession();
    try {
      const { result, exceptionDetails } = await session.send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (exceptionDetails) throw new Error(`SW evaluate failed: ${exceptionDetails.text}`);
      return result.value;
    } finally {
      await session.detach().catch(() => undefined);
    }
  };
  const swEval = (fn, arg) => swEvalRaw(`(${fn.toString()})(${JSON.stringify(arg ?? null)})`);

  /**
   * OVERLAY_SPEC §2's fourth condition, and the only one no assertion had ever read back:
   * `readyHardened`. `harden()` records `E_STORAGE_ACCESS_LEVEL` in
   * `storage.session["diag.startupErrors"]` when `setAccessLevel` fails, and `isHardened`
   * is false for exactly that code — which makes `deliverableChannels()` drop `overlay`
   * and `inject.ts`'s guard 1 refuse every injection. Measured, not assumed, because a
   * false here would silently turn every overlay assertion below into a clamp.
   */
  const hardening = async () => {
    const errors = await swEvalRaw(
      `chrome.storage.session.get("diag.startupErrors").then((g) => g["diag.startupErrors"] ?? [])`,
    );
    return {
      startupErrors: errors,
      accessLevelFailed: Array.isArray(errors) && errors.some((e) => String(e).startsWith("E_STORAGE_ACCESS_LEVEL")),
    };
  };

  const swReady = await (async () => {
    for (let i = 0; i < 50; i++) {
      const ok = await swEval(
        () =>
          typeof chrome !== "undefined" &&
          typeof chrome.idle === "object" &&
          typeof chrome.scripting === "object" &&
          typeof chrome.permissions === "object",
      ).catch(() => false);
      if (ok === true) return true;
      await sleep(200);
    }
    return false;
  })();
  check("the service worker's chrome bindings came up", swReady === true);
  const hardened = await hardening();
  summary.steps.hardening = hardened;
  check(
    "hardening resolved, which is OVERLAY_SPEC §2's fourth condition — a failed `setAccessLevel` would drop `overlay` from every channel set and make inject.ts's guard 1 refuse every injection, so every overlay assertion below would measure a clamp",
    hardened.accessLevelFailed === false,
    hardened,
  );

  /**
   * Runs `fn` in the page's ISOLATED world through `chrome.scripting`, the same API and
   * the same world the product's own two injection calls use. `documentId` null targets
   * the top frame (call 1's shape); a string targets that document (call 2's shape, which
   * is what makes T9 fail instead of landing in a new document).
   */
  const runIso = (tabId, documentId, fn, args = []) =>
    swEvalRaw(
      `chrome.scripting.executeScript({
         target: ${documentId === null ? `{tabId: ${tabId}, frameIds: [0]}` : `{tabId: ${tabId}, documentIds: [${JSON.stringify(documentId)}]}`},
         world: "ISOLATED",
         func: ${fn.toString()},
         args: ${JSON.stringify(args)},
       }).then((r) => r.map((x) => x.result)).catch((e) => ({injectError: String(e?.message ?? e)}))`,
    );
  /** Call 1: the real built file, into the top frame. Returns its `documentId`. */
  const injectOverlayFile = (tabId) =>
    swEvalRaw(
      `chrome.scripting.executeScript({
         target: {tabId: ${tabId}, frameIds: [0]},
         files: ["overlay.js"],
         world: "ISOLATED",
       }).then((r) => r.map((x) => x.documentId)).catch((e) => ({injectError: String(e?.message ?? e)}))`,
    );
  /** The tab id of the newest tab whose url contains `fragment`. */
  const tabIdFor = (fragment) =>
    swEvalRaw(
      `chrome.tabs.query({}).then((tabs) => tabs.filter((t) => (t.url ?? "").includes(${JSON.stringify(fragment)})).map((t) => t.id).pop() ?? null)`,
    );

  // ---- the idle patch (variance 4) ----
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

  // ---- the notification spy (variance 5) ----
  const CREATE_LOG_KEY = "__fb_e2e_overlay_creates";
  const installCreateSpy = (delayMs) =>
    swEvalRaw(
      `(async (delay) => {
        if (globalThis.__fbRealCreate === undefined)
          globalThis.__fbRealCreate = chrome.notifications.create.bind(chrome.notifications);
        const real = globalThis.__fbRealCreate;
        const KEY = ${JSON.stringify(CREATE_LOG_KEY)};
        chrome.notifications.create = async (id, options) => {
          if (delay > 0 && typeof id === "string" && id.startsWith("fb.alert."))
            await new Promise((r) => setTimeout(r, delay));
          const created = await real(id, options);
          const got = await chrome.storage.session.get(KEY);
          await chrome.storage.session.set({
            [KEY]: [...(got[KEY] ?? []), {id, title: options?.title ?? null, message: options?.message ?? null,
              buttons: (options?.buttons ?? []).map((b) => b.title), at: Date.now()}],
          });
          return created;
        };
        return {wrapped: chrome.notifications.create !== real, delay};
      })(${delayMs})`,
    );

  // ---- the panel: the only surface the "user" touches ----
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e?.message ?? e)));
  await page.goto(origin + "sidepanel.html", { waitUntil: "load", timeout: 15_000 });

  let seq = 0;
  const SEND_TIMEOUT_MS = 30_000;
  const timedOutCommands = [];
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
      [{ v: 1, id: `e2e-overlay-${++seq}`, type, payload }, SEND_TIMEOUT_MS],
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
  const overlayPendingOf = () =>
    page.evaluate(async () => (await chrome.storage.session.get("overlay.pending"))["overlay.pending"] ?? null);
  const interventionsOf = async (sessionId) =>
    (await readStores()).interventions.filter((r) => r.sessionId === sessionId);
  const creates = () => page.evaluate(async (k) => (await chrome.storage.session.get(k))[k] ?? [], CREATE_LOG_KEY);
  const diagOf = () => page.evaluate(async () => (await chrome.storage.local.get("diag.log"))["diag.log"] ?? null);
  const panel = () =>
    page.evaluate(() => ({
      notices: [...document.querySelectorAll("p.fb-notice")].map((p) => p.textContent ?? ""),
    }));
  const openWindow = (url) => page.evaluate((u) => chrome.windows.create({ url: u, focused: true }), url);
  const closeWindow = (id) => page.evaluate((w) => chrome.windows.remove(w).catch(() => undefined), id);
  const createTab = (windowId, url) =>
    page.evaluate(([w, u]) => chrome.tabs.create({ windowId: w, url: u, active: true }), [windowId, url]);
  const settle = () => sleep(2_000);

  const waitFor = async (read, predicate, timeoutMs, everyMs = 2_000) => {
    const t0 = Date.now();
    for (;;) {
      const value = await read().catch(() => undefined);
      if (predicate(value)) return { ok: true, waitedMs: Date.now() - t0, value };
      if (Date.now() - t0 >= timeoutMs) return { ok: false, waitedMs: Date.now() - t0, value };
      await sleep(everyMs);
    }
  };
  const waitForSnapshot = (p, t, e) => waitFor(snapshotOf, p, t, e);
  const waitForState = (p, t, e) => waitFor(activeState, p, t, e);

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
    };
    check(
      `prefs (${label}): prefs.get reads every written value back — a rejected write fails here, not later`,
      matches === true,
      summary.steps[`prefs:${label}`],
    );
    if (!matches) throw new Error(`preferences for ${label} were not accepted; the timings below would be fiction`);
    return prefs;
  };

  // =====================================================================================
  // The rig: real overlays in real pages, by the product's own two-call protocol.
  // =====================================================================================

  /** Walks a pierced DOM tree, closed shadow roots included (DevTools sees them; no page can). */
  const walkPierced = (node, visit) => {
    visit(node);
    for (const child of node.children ?? []) walkPierced(child, visit);
    for (const shadowRoot of node.shadowRoots ?? []) walkPierced(shadowRoot, visit);
    if (node.contentDocument) walkPierced(node.contentDocument, visit);
  };
  /** The overlay's host element and its closed shadow root, read through CDP. */
  const readOverlay = async (cdp) => {
    const doc = await cdp.send("DOM.getDocument", { depth: -1, pierce: true }).catch(() => null);
    if (doc === null) return { present: false };
    let host = null;
    walkPierced(doc.root, (n) => {
      if (n.nodeName === "FB-FOCUS-OVERLAY") host = n;
    });
    if (host === null) return { present: false };
    const shadowRoot = (host.shadowRoots ?? [])[0];
    const html = shadowRoot ? await cdp.send("DOM.getOuterHTML", { nodeId: shadowRoot.nodeId }) : { outerHTML: "" };
    return { present: true, shadowRootType: shadowRoot?.shadowRootType ?? null, html: html.outerHTML };
  };
  /** The on-screen box of the shadow-root button whose words are `text`. */
  const buttonBox = async (cdp, text) => {
    const doc = await cdp.send("DOM.getDocument", { depth: -1, pierce: true }).catch(() => null);
    if (doc === null) return null;
    let hit = null;
    walkPierced(doc.root, (n) => {
      if (n.nodeName !== "BUTTON") return;
      const words = (n.children ?? [])
        .map((c) => c.nodeValue ?? "")
        .join("")
        .trim();
      if (words === text && hit === null) hit = n;
    });
    if (hit === null) return null;
    const box = await cdp.send("DOM.getBoxModel", { nodeId: hit.nodeId }).catch(() => null);
    if (box === null) return null;
    const q = box.model.content;
    return { nodeId: hit.nodeId, x: (q[0] + q[4]) / 2, y: (q[1] + q[5]) / 2, width: box.model.width };
  };
  /** A genuinely trusted click: the browser generates the event, so `isTrusted` is true. */
  const trustedClick = async (cdp, at) => {
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: at.x,
      y: at.y,
      button: "left",
      clickCount: 1,
    });
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: at.x,
      y: at.y,
      button: "left",
      clickCount: 1,
    });
  };
  const trustedEscape = async (cdp) => {
    const key = { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 };
    await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
  };
  /** What is at this point on screen, piercing shadow DOM: the clickjacking measurement. */
  const nodeAt = async (cdp, at) => {
    const loc = await cdp
      .send("DOM.getNodeForLocation", {
        x: Math.round(at.x),
        y: Math.round(at.y),
        includeUserAgentShadowDOM: true,
      })
      .catch(() => null);
    if (loc === null) return null;
    const described = await cdp
      .send("DOM.describeNode", loc.nodeId ? { nodeId: loc.nodeId } : { backendNodeId: loc.backendNodeId })
      .catch(() => null);
    if (described === null) return null;
    const attrs = described.node.attributes ?? [];
    const id = attrs[attrs.indexOf("id") + 1];
    return { nodeName: described.node.nodeName, id: attrs.includes("id") ? id : null };
  };

  /**
   * Mounts the real built overlay in a fresh page, by the product's own protocol, with the
   * harness's `sendMessage` recorder installed first. Returns everything needed to drive it.
   */
  const mountRig = async (hostile = "", countdownSec = RIG_COUNTDOWN) => {
    const host = nextRigHost();
    const target = await browser.newPage();
    const net = { requests: [], contexts: [], failed: [] };
    const cdp = await target.createCDPSession();
    cdp.on("Network.requestWillBeSent", (e) => net.requests.push({ url: e.request.url, initiator: e.initiator.type }));
    cdp.on("Network.loadingFailed", (e) => net.failed.push(e.errorText));
    cdp.on("Runtime.executionContextCreated", (e) =>
      net.contexts.push({
        name: e.context.name,
        origin: e.context.origin,
        type: e.context.auxData?.type ?? null,
        isDefault: e.context.auxData?.isDefault ?? null,
      }),
    );
    // AC-10: the observer is on BEFORE the page loads and long before anything is injected.
    await cdp.send("Network.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("DOM.enable");
    await target.goto(pageUrl(host, TITLES.rig, hostile), { waitUntil: "load", timeout: 20_000 });
    const tabId = await tabIdFor(host);
    // The page's own view of the host element's life, with timestamps. The host lives in the
    // light DOM, so page script can see it come and go even though the shadow root is closed.
    await target.evaluate(() => {
      window.__fbLife = [];
      const look = () => {
        const present = document.querySelector("fb-focus-overlay") !== null;
        const last = window.__fbLife[window.__fbLife.length - 1];
        if (last === undefined || last.present !== present) window.__fbLife.push({ present, at: Date.now() });
      };
      new MutationObserver(look).observe(document.documentElement, { childList: true, subtree: true });
      look();
    });
    // Variance 3: the recorder, in the isolated world, before overlay.js.
    await runIso(tabId, null, () => {
      globalThis.__fbE2eSends = [];
      const real = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = (m) => {
        globalThis.__fbE2eSends.push(m);
        return real(m).catch(() => undefined);
      };
      return true;
    });
    const call1 = await injectOverlayFile(tabId);
    const documentId = Array.isArray(call1) ? call1[0] : undefined;
    const call2 =
      documentId === undefined
        ? { injectError: "no documentId from call 1" }
        : await runIso(
            tabId,
            documentId,
            (config) => {
              // `applyOverlayConfig` from src/shell/adapters/inject.ts, which Chrome
              // serialises into the page exactly like this.
              const doc = document;
              if (!("fbOverlayConfig" in doc)) return "no_overlay";
              doc.fbOverlayConfig = config;
              return "ok";
            },
            [{ nonce: RIG_NONCE, interventionId: "iv-e2e-rig", countdownSec, labels: RIG_LABELS }],
          );
    await sleep(300);
    return {
      page: target,
      host,
      cdp,
      tabId,
      documentId,
      call1,
      call2,
      net,
      sends: () => runIso(tabId, documentId, () => globalThis.__fbE2eSends ?? []).then((r) => r?.[0] ?? []),
      life: () => target.evaluate(() => window.__fbLife ?? []),
      close: async () => {
        await runIso(tabId, documentId, () => {
          document.fbOverlayConfig = null;
          return true;
        }).catch(() => undefined);
        await target.close().catch(() => undefined);
      },
    };
  };

  // ---- §8.9 / D-095: the expando, which everything else rests on -----------------------
  const rig = await mountRig();
  check(
    "the rig mounted the REAL built overlay.js by the product's own two calls, into the isolated world",
    rig.call2?.[0] === "ok" && typeof rig.documentId === "string",
    { call1: rig.call1, call2: rig.call2 },
  );
  const mounted = await readOverlay(rig.cdp);
  check(
    "the overlay is on the page, inside a CLOSED shadow root, rendering the bank's own words",
    mounted.present === true &&
      mounted.shadowRootType === "closed" &&
      mounted.html.includes(bank["overlay.title.generic"]) &&
      mounted.html.includes(bank["action.back"]),
    { present: mounted.present, type: mounted.shadowRootType, bytes: mounted.html.length },
  );

  const mainWorld = await rig.page.evaluate((nonce) => {
    const doc = document;
    const sweep = () => {
      const hits = [];
      try {
        if (document.documentElement.outerHTML.includes(nonce)) hits.push("documentElement.outerHTML");
      } catch {
        hits.push("documentElement.outerHTML (threw)");
      }
      try {
        for (const k of Object.keys(window)) {
          let v;
          try {
            v = window[k];
          } catch {
            continue;
          }
          if (typeof v === "string" && v.includes(nonce)) hits.push(`window.${k}`);
        }
      } catch {
        hits.push("window (threw)");
      }
      for (const [name, store] of [
        ["localStorage", window.localStorage],
        ["sessionStorage", window.sessionStorage],
      ]) {
        try {
          if (JSON.stringify(Object.entries(store)).includes(nonce)) hits.push(name);
        } catch {
          // A store the page cannot open cannot be a leak.
        }
      }
      try {
        if (document.cookie.includes(nonce)) hits.push("document.cookie");
      } catch {
        // ditto
      }
      const host = document.querySelector("fb-focus-overlay");
      if (host !== null) {
        if (host.outerHTML.includes(nonce)) hits.push("host.outerHTML");
        for (const a of host.getAttributeNames()) if ((host.getAttribute(a) ?? "").includes(nonce)) hits.push(`@${a}`);
        if (JSON.stringify(host.dataset ?? {}).includes(nonce)) hits.push("host.dataset");
      }
      return hits;
    };
    // The control: an expando the PAGE sets itself. The same reader must see this one.
    doc.__fbPageControl = "the page can see its own expandos";
    const host = document.querySelector("fb-focus-overlay");
    return {
      inOperator: "fbOverlayConfig" in doc,
      readValue: String(doc.fbOverlayConfig),
      descriptor: String(Object.getOwnPropertyDescriptor(doc, "fbOverlayConfig")),
      ownKeys: Reflect.ownKeys(doc)
        .map(String)
        .filter((k) => k.toLowerCase().includes("fboverlay")),
      forIn: (() => {
        const found = [];
        for (const k in doc) if (String(k).toLowerCase().includes("fboverlay")) found.push(k);
        return found;
      })(),
      assignThrew: (() => {
        // A page that tries to drive the channel itself: if the setter were shared, this
        // would mount an overlay of the page's own choosing.
        try {
          doc.fbOverlayConfig = { nonce: "page-owned", interventionId: "x", countdownSec: 5, labels: {} };
          return false;
        } catch (e) {
          return String(e?.name);
        }
      })(),
      hostPresent: host !== null,
      hostShadowRoot: host === null ? null : String(host.shadowRoot),
      nonceHits: sweep(),
      pageControlVisible: "__fbPageControl" in doc,
    };
  }, RIG_NONCE);
  const isolatedWorld = (
    await runIso(rig.tabId, rig.documentId, () => ({
      inOperator: "fbOverlayConfig" in document,
      seesPageControl: "__fbPageControl" in document,
      shadowRoot: String(document.querySelector("fb-focus-overlay")?.shadowRoot),
    }))
  )?.[0];
  summary.expando = { mainWorld, isolatedWorld };
  // *** The headline. If this fails the nonce is readable by every page the overlay is
  // injected into and the channel has to be redesigned (D-095). ***
  check(
    "§8.9 / D-095 (BLOCKING): page script in the MAIN world cannot see `document.fbOverlayConfig` — not by `in`, not by reading it, not by its descriptor, not through Reflect.ownKeys, not through for…in",
    mainWorld.inOperator === false &&
      mainWorld.readValue === "undefined" &&
      mainWorld.descriptor === "undefined" &&
      mainWorld.ownKeys.length === 0 &&
      mainWorld.forIn.length === 0,
    mainWorld,
  );
  check(
    "control: the same MAIN-world reader DOES see an expando the page sets itself, and the isolated world does NOT — so the check above reports isolation rather than a reader that cannot read",
    mainWorld.pageControlVisible === true &&
      isolatedWorld?.inOperator === true &&
      isolatedWorld?.seesPageControl === false,
    { mainWorld: mainWorld.pageControlVisible, isolated: isolatedWorld },
  );
  check(
    "§8.9: the nonce appears nowhere the page can reach — not in the DOM, not on `window`, not in web storage or cookies, not on the host element or its attributes",
    Array.isArray(mainWorld.nonceHits) && mainWorld.nonceHits.length === 0,
    mainWorld.nonceHits,
  );
  check(
    "§8.9: the shadow root is closed to page script, so the page cannot read what the overlay renders through it either",
    mainWorld.hostPresent === true && mainWorld.hostShadowRoot === "null" && isolatedWorld?.shadowRoot === "null",
    { page: mainWorld.hostShadowRoot, isolated: isolatedWorld?.shadowRoot },
  );
  const afterPageAssign = await readOverlay(rig.cdp);
  check(
    "§8.9: a page's own assignment to `document.fbOverlayConfig` mounts nothing — it writes a plain property in the page's own world and the real overlay is untouched",
    mainWorld.assignThrew === false && afterPageAssign.present === true && (await rig.sends()).length === 0,
    { assign: mainWorld.assignThrew, overlayStillOurs: afterPageAssign.present },
  );

  // ---- §8.4: the synthetic click, and the control that makes it mean something ---------
  const syntheticResult = await rig.page.evaluate(() => {
    const host = document.querySelector("fb-focus-overlay");
    const done = [];
    try {
      host.click();
      done.push("host.click()");
    } catch (e) {
      done.push(`host.click() threw ${e?.name}`);
    }
    try {
      host.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true, cancelable: true }));
      done.push("new MouseEvent('click')");
    } catch (e) {
      done.push(`MouseEvent threw ${e?.name}`);
    }
    try {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
      host.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
      done.push("new KeyboardEvent('keydown', Escape)");
    } catch (e) {
      done.push(`KeyboardEvent threw ${e?.name}`);
    }
    // Also: a `cancel` event aimed at whatever the page can reach, which is what Escape
    // becomes inside the dialog.
    try {
      host.dispatchEvent(new Event("cancel", { bubbles: true, composed: true, cancelable: true }));
      done.push("new Event('cancel')");
    } catch (e) {
      done.push(`cancel threw ${e?.name}`);
    }
    return done;
  });
  await sleep(500);
  const afterSynthetic = await rig.sends();
  const stillUpAfterSynthetic = await readOverlay(rig.cdp);
  summary.steps.synthetic = { dispatched: syntheticResult, sends: afterSynthetic };
  check(
    "§8.4 / T8: every event the PAGE can dispatch at the overlay changes nothing — no overlay.response is sent and the overlay is still up",
    afterSynthetic.length === 0 && stillUpAfterSynthetic.present === true,
    summary.steps.synthetic,
  );
  const continueBox = await buttonBox(rig.cdp, bank["action.continueAnyway"]);
  check(
    "the button the synthetic events were aimed at is really there, with a real box on screen",
    continueBox !== null && continueBox.width > 0,
    continueBox,
  );
  if (continueBox !== null) await trustedClick(rig.cdp, continueBox);
  await sleep(600);
  const afterTrusted = await rig.sends();
  const goneAfterTrusted = await readOverlay(rig.cdp);
  summary.controls.trustedClick = { sends: afterTrusted, overlayGone: goneAfterTrusted.present === false };
  check(
    "control for §8.4: a click the BROWSER generated at that same button sends exactly one overlay.response carrying `continue` — so the check above is not passing because the button is dead",
    afterTrusted.length === 1 &&
      afterTrusted[0]?.type === "overlay.response" &&
      afterTrusted[0]?.nonce === RIG_NONCE &&
      afterTrusted[0]?.payload?.response === "continue" &&
      goneAfterTrusted.present === false,
    summary.controls.trustedClick,
  );

  // ---- §8.6 / AC-10: the content-script context's network, for the life of an overlay ---
  const overlayLife = await rig.life();
  const duringOverlay = rig.net.requests.filter((r) => !r.url.startsWith("data:"));
  const strayDuringOverlay = duringOverlay.filter(
    (r) => !r.url.startsWith(`http://${rig.host}:${PORT}/page`) && !r.url.endsWith("/favicon.ico"),
  );
  const isolatedContext = rig.net.contexts.find(
    (c) => c.type === "isolated" && String(c.origin).startsWith(`chrome-extension://${extId}`),
  );
  summary.steps.ac10 = {
    observedRequests: duringOverlay.map((r) => r.url),
    stray: strayDuringOverlay.map((r) => r.url),
    loadingFailed: rig.net.failed,
    life: overlayLife,
    isolatedContext: isolatedContext ?? null,
    contexts: rig.net.contexts,
  };
  check(
    "§8.6 / AC-10 (content-script context): for the whole life of an overlay — mount, countdown, synthetic events, a trusted answer and teardown — the page the overlay lives in asked the network for nothing but its own document",
    strayDuringOverlay.length === 0 && overlayLife.length >= 2,
    summary.steps.ac10,
  );
  check(
    "§8.6: the content-script context really existed in that page, so the sweep above swept something — Chrome reports an ISOLATED world owned by this extension",
    isolatedContext !== undefined,
    isolatedContext ?? rig.net.contexts,
  );
  // The positive control: a request the harness causes from INSIDE that same isolated
  // world. Without it, a sweep that saw nothing because `Network.enable` never took
  // would read as silence — and silence is exactly what AC-10 passes on.
  const controlUrl = `http://${rig.host}:${PORT}${CONTROL_PATH}?from=content-script`;
  const controlFetch = (
    await runIso(
      rig.tabId,
      rig.documentId,
      async (u) => {
        try {
          const r = await fetch(u);
          return `resolved ${r.status}`;
        } catch (e) {
          return `rejected ${e?.name}`;
        }
      },
      [controlUrl],
    )
  )?.[0];
  await sleep(600);
  summary.controls.ac10 = {
    result: controlFetch,
    observedByCdp: rig.net.requests.some((r) => r.url.includes(CONTROL_PATH)),
    serverHits: serverHits.filter((u) => u.includes("from=content-script")).length,
  };
  check(
    "control for §8.6: a fetch the harness makes from inside that same isolated world IS caught by this observer and IS seen by the local server — a broken observer fails here instead of passing the sweep above",
    summary.controls.ac10.observedByCdp === true && summary.controls.ac10.serverHits === 1,
    summary.controls.ac10,
  );
  note(
    "AC-10 attribution, stated precisely: a content script runs inside the page's own renderer, so its " +
      "requests appear on the PAGE target's Network domain and not on a target of their own. The initiator " +
      "stack of an injected function carries no script URL, so a request cannot be attributed to overlay.js " +
      "by URL. What is asserted is therefore that the page made NO request beyond its own document while the " +
      "overlay lived, on pages that make none of their own — with the control above proving an isolated-world " +
      "request is visible there at all.",
  );

  // ---- §8.1's content half: the countdown, the line at zero, and Escape ---------------
  const rigB = await mountRig("", RIG_COUNTDOWN);
  const countAt = (html) => (/class="count"[^>]*>(\d+)</.exec(html) ?? [])[1] ?? null;
  const t0Html = (await readOverlay(rigB.cdp)).html;
  // A trusted click DURING the countdown: "Take a break" opens the overlay's own chooser,
  // which is a visible effect that does not settle the intervention, so the countdown can
  // be watched to zero on the same overlay (D-092: the countdown is a display, not a gate).
  const breakBox = await buttonBox(rigB.cdp, bank["action.break"]);
  if (breakBox !== null) await trustedClick(rigB.cdp, breakBox);
  await sleep(300);
  const afterChooser = await readOverlay(rigB.cdp);
  const chooserOpen = /<div class="chooser"(?![^>]*hidden)/.test(afterChooser.html);
  summary.steps.countdown = {
    configuredSec: RIG_COUNTDOWN,
    at0: countAt(t0Html),
    chooserOpenedDuringCountdown: chooserOpen,
    sendsAfterChooserClick: await rigB.sends(),
  };
  check(
    "§8.1 / AC-05: the countdown shows the CONFIGURED seconds, not the default — 7 was asked for and 7 is rendered",
    summary.steps.countdown.at0 === String(RIG_COUNTDOWN),
    summary.steps.countdown,
  );
  check(
    "§8.1 / AC-05 / D-092: a trusted click DURING the countdown is acted on — the overlay's own break chooser opens, and no response is sent, so the countdown is a display and not a gate",
    chooserOpen === true && summary.steps.countdown.sendsAfterChooserClick.length === 0,
    summary.steps.countdown,
  );
  // Read the mid-point AFTER the countdown has had time to tick at least twice: the
  // interval is 1,000 ms, so a reading taken within the first second is still the start
  // value and says nothing. (Run 1 of this suite failed here for exactly that reason.)
  await sleep(2_400);
  const midHtml = (await readOverlay(rigB.cdp)).html;
  await sleep((RIG_COUNTDOWN + 2) * 1_000);
  const zero = await readOverlay(rigB.cdp);
  summary.steps.countdown.mid = countAt(midHtml);
  summary.steps.countdown.atZero = countAt(zero.html);
  summary.steps.countdown.doneLine = zero.html.includes(bank["overlay.countdownDone"]);
  summary.steps.countdown.stillUp = zero.present;
  check(
    '§8.1 / D-092: the countdown really counts down, and AT ZERO the line becomes overlay.countdownDone — "Ready when you are." — and the overlay STAYS UP',
    Number(summary.steps.countdown.mid) < RIG_COUNTDOWN &&
      summary.steps.countdown.atZero === "0" &&
      summary.steps.countdown.doneLine === true &&
      zero.present === true,
    summary.steps.countdown,
  );
  await trustedEscape(rigB.cdp);
  await sleep(600);
  const escapeSends = await rigB.sends();
  const afterEscape = await readOverlay(rigB.cdp);
  summary.steps.escape = { sends: escapeSends, gone: afterEscape.present === false };
  check(
    "§8.1 / AC-05 / T13: a trusted Escape dismisses the overlay at once and sends `dismissed` — the escape hatch exists and works after the countdown has finished",
    escapeSends.length === 1 && escapeSends[0]?.payload?.response === "dismissed" && afterEscape.present === false,
    summary.steps.escape,
  );
  check(
    "§8.6 / OVERLAY_SPEC §1.3: with showTaskLabel off, nothing the overlay rendered names the page or the task — the generic title is what reached the page's DOM",
    zero.html.includes(bank["overlay.title.generic"]) &&
      !zero.html.includes(TITLES.rig) &&
      !zero.html.includes(".localhost") &&
      !zero.html.includes("http://"),
    { title: bank["overlay.title.generic"], bytes: zero.html.length },
  );
  await rigB.close();

  // ---- §8.5 / T9: the navigation race, as a browser fact ------------------------------
  const racePage = await browser.newPage();
  await racePage.goto(pageUrl(RACE_HOST, "before"), { waitUntil: "load", timeout: 20_000 });
  const raceTab = await tabIdFor(RACE_HOST);
  const raceDoc = (await injectOverlayFile(raceTab))?.[0];
  await racePage.goto(pageUrl(RACE_HOST, "after"), { waitUntil: "load", timeout: 20_000 });
  await sleep(300);
  const raceCall2 = await runIso(
    raceTab,
    raceDoc,
    (config) => {
      const doc = document;
      if (!("fbOverlayConfig" in doc)) return "no_overlay";
      doc.fbOverlayConfig = config;
      return "ok";
    },
    [{ nonce: RIG_NONCE, interventionId: "iv-e2e-race", countdownSec: 5, labels: RIG_LABELS }],
  );
  const raceOverlay = await racePage.evaluate(() => document.querySelector("fb-focus-overlay") !== null);
  summary.steps.raceBrowserFact = { documentId: raceDoc, call2: raceCall2, overlayInNewDocument: raceOverlay };
  check(
    "§8.5 / T9 (the browser fact): with the document replaced between the two calls, call 2 aimed at call 1's documentId FAILS — Chrome refuses the target outright — and the new document has no overlay in it",
    typeof raceDoc === "string" &&
      typeof raceCall2?.injectError === "string" &&
      raceCall2.injectError.includes("No document with id") &&
      raceOverlay === false,
    summary.steps.raceBrowserFact,
  );
  await racePage.close();

  // ---- §7.1: what a hostile page can and cannot do to it -------------------------------
  // Day 05 measured a max-z-index cover. The unmeasured parts were an ancestor filter or
  // opacity on <html> and the <dialog> contention fallback. Nothing here is a claim that
  // "hostile CSS is handled": the hole SECURITY T17/T18 accept is page SCRIPT removing the
  // element, which no CSS armour addresses and which this does not test.
  const hostileResults = {};
  for (const mode of ["", "cover", "filter", "opacity", "modal"]) {
    const h = await mountRig(mode, 10);
    const view = await readOverlay(h.cdp);
    const box = await buttonBox(h.cdp, bank["action.continueAnyway"]);
    const at = box === null ? null : await nodeAt(h.cdp, box);
    const up = await h.page.screenshot({ encoding: "base64" }).catch(() => "");
    // Take the overlay away and shoot again. Identical pixels mean it was rendering
    // nothing; different pixels mean the page's CSS did not erase it. This is a crude
    // measurement and is reported as one — it says "something of it reached the screen",
    // not "it looked right", which is M-class (OVERLAY_SPEC §7.5).
    await runIso(h.tabId, h.documentId, () => {
      document.fbOverlayConfig = null;
      return true;
    });
    await sleep(400);
    const down = await h.page.screenshot({ encoding: "base64" }).catch(() => "");
    hostileResults[mode === "" ? "plain" : mode] = {
      present: view.present,
      hitNodeAtButton: at,
      boxWidth: box?.width ?? null,
      pixelsChanged: hash(up) !== hash(down),
      shots: { up: hash(up), down: hash(down) },
    };
    await h.page.close().catch(() => undefined);
  }
  // The click half, on the cover page: a hit test says what is on top; a trusted click
  // says whether the overlay really receives it.
  const covered = await mountRig("cover", 10);
  const coveredBox = await buttonBox(covered.cdp, bank["action.continueAnyway"]);
  if (coveredBox !== null) await trustedClick(covered.cdp, coveredBox);
  await sleep(600);
  hostileResults.cover.trustedClickReached = (await covered.sends()).length === 1;
  await covered.close();
  summary.steps.hostile = hostileResults;
  check(
    "§7.1 / T19: a page element at the maximum z-index covering the whole viewport takes neither the hit test nor a trusted click at the overlay's button — the top layer holds (Day 05's probe, re-measured, and now with a real click)",
    hostileResults.cover.hitNodeAtButton?.nodeName === "BUTTON" && hostileResults.cover.trustedClickReached === true,
    hostileResults.cover,
  );
  check(
    "§7.1 (not measured before): an ancestor `filter` on <html> does not erase the overlay — the overlay's button is still the hit target and the screen still changes when it is taken away, while the page's own content is filtered away",
    hostileResults.filter.present === true &&
      hostileResults.filter.hitNodeAtButton?.nodeName === "BUTTON" &&
      hostileResults.filter.pixelsChanged === true,
    hostileResults.filter,
  );
  check(
    "§7.1 (not measured before): an ancestor `opacity` on <html> does not erase it either, by the same two measurements",
    hostileResults.opacity.present === true &&
      hostileResults.opacity.hitNodeAtButton?.nodeName === "BUTTON" &&
      hostileResults.opacity.pixelsChanged === true,
    hostileResults.opacity,
  );
  check(
    "control for §7.1: on a page with no hostile CSS at all, the same two measurements say the same thing — so the three above are not reporting a measurement that always passes",
    hostileResults.plain.hitNodeAtButton?.nodeName === "BUTTON" && hostileResults.plain.pixelsChanged === true,
    hostileResults.plain,
  );
  // The contention fallback: it is reached only when `showModal()` throws, and on this
  // Chrome it does not throw with a page modal already open — modal dialogs stack. So the
  // fallback branch was NOT exercised, and the hit test proves which branch ran: a dialog
  // that fell back to `dialog.open = true` renders in normal flow, where the page's
  // max-z-index cover WOULD win.
  check(
    "§7.1: with the page's own modal dialog already open AND a max-z-index cover over it, the overlay's button is still the hit target — on this Chrome `showModal()` does not throw, so the top-layer path, not the fallback, is what ran",
    hostileResults.modal.present === true && hostileResults.modal.hitNodeAtButton?.nodeName === "BUTTON",
    hostileResults.modal,
  );
  finding(
    "The `<dialog>` contention fallback (`dialog.open = true`, src/content/overlay.ts) was NOT exercised by this " +
      `run. Chrome ${summary.chrome} stacks modal dialogs, so showModal() does not throw when the page already has ` +
      "one open, which was the route OVERLAY_SPEC §7 expected to reach it. The hit test above distinguishes the two " +
      "branches — the fallback renders in normal flow, where the page's max-z-index cover would win — and it reports " +
      "the top-layer branch in every case measured. What would settle the fallback is a document state in which " +
      "showModal() really throws (a detached document, or a Chrome that refuses a second modal); neither is " +
      "reachable from here. Until then the fallback's rendering is unproven in a browser and its unit tests are " +
      "what stand behind it.",
  );
  finding(
    "NOT COVERED, and not dressed up as covered: a hostile page can remove the overlay's host element in two lines " +
      "of script. Nothing in this file tests that, because nothing in the product prevents it — SECURITY T17/T18 " +
      "accept it as residual and D-095 records the architect's decision not to ship a re-insertion loop inside " +
      "someone else's page. The §7.1 checks above are about page CSS and the top layer only.",
  );
  await rig.close();

  // =====================================================================================
  // The product's own path. Three Strict sessions; see the header for why there are three
  // and why each is capped at three deliveries.
  // =====================================================================================
  const parsed = await send("parse.intent", { text: SENTENCE });
  const draft = parsed?.data?.draft;
  check(
    "the session is built from a real parse of a real sentence",
    parsed?.ok === true && typeof draft?.taskLabel === "string" && draft.taskLabel.length > 0,
    { ok: parsed?.ok, taskLabel: draft?.taskLabel },
  );
  if (typeof draft?.taskLabel !== "string") throw new Error("no draft: nothing below can run");
  const draftFor = (mode) => ({ ...draft, allowedHosts: [...(draft.allowedHosts ?? []), RELEVANT_HOST], mode });
  const TASK = draft.taskLabel;

  const driveToDrifted = async (label, driftMs) => {
    const win = await openWindow(pageUrl(RELEVANT_HOST, TITLES.relevant));
    const relevantTab = win?.tabs?.[0]?.id;
    await settle();
    await pinActive();
    await sleep(1_500);
    const onTask = await snapshotOf();
    check(
      `${label}: the session starts on_task on the relevant page, with attention ACTIVE_INPUT`,
      onTask?.session?.status === "on_task" && onTask?.session?.attention === "ACTIVE_INPUT",
      { status: onTask?.session?.status, attention: onTask?.session?.attention },
    );
    const irrelevantTab = await createTab(win.id, pageUrl(IRRELEVANT_HOST, TITLES.irrelevant));
    const drifted = await waitForSnapshot((s) => s?.session?.status === "drifted", driftMs + 150_000, 2_000);
    const st = await activeState();
    const rows = (await readStores()).segments
      .filter((s) => s.sessionId === st?.session?.id)
      .sort((a, b) => a.seq - b.seq);
    const newest = rows[rows.length - 1];
    check(
      `${label}: the page the drift is about really is LIKELY_IRRELEVANT to the classifier`,
      newest?.host === IRRELEVANT_HOST && newest?.class === "LIKELY_IRRELEVANT",
      { host: newest?.host, class: newest?.class },
    );
    check(
      `${label}: DRIFTED is reached past the drift floor, with attention still ACTIVE_INPUT`,
      drifted.ok === true &&
        drifted.value?.session?.attention === "ACTIVE_INPUT" &&
        st?.drift?.phase === "DRIFTED" &&
        st?.drift?.accumulatedMs >= driftMs,
      { reached: drifted.ok, afterMs: drifted.waitedMs, drift: st?.drift },
    );
    return { win, relevantTab, irrelevantTab, episodeId: st?.drift?.episodeId };
  };

  /**
   * The page's own record of the host element coming and going, with timestamps. The host
   * lives in the page's light DOM, so page script can see it arrive and leave even though
   * the shadow root is closed to it — which makes the page itself the witness for how long
   * the overlay was really there.
   */
  const watchHostElement = (target) =>
    target.evaluate(() => {
      window.__fbLife = [];
      const look = () => {
        const present = document.querySelector("fb-focus-overlay") !== null;
        const last = window.__fbLife[window.__fbLife.length - 1];
        if (last === undefined || last.present !== present) window.__fbLife.push({ present, at: Date.now() });
      };
      new MutationObserver(look).observe(document.documentElement, { childList: true, subtree: true });
      look();
    });

  /** The puppeteer Page for the drifted tab, so its DOM and its input can be driven. */
  const driftedPage = async () => {
    for (let i = 0; i < 30; i++) {
      const found = (await browser.pages()).find((p) => p.url().includes(IRRELEVANT_HOST));
      if (found !== undefined) return found;
      await sleep(300);
    }
    return null;
  };

  /** Waits for `sessionCount` to reach `n`, i.e. for the nth delivery to be counted. */
  const waitForDelivery = (n, timeoutMs) => waitForState((s) => (s?.policy?.sessionCount ?? 0) >= n, timeoutMs, 2_000);

  const STRICT_PREFS = {
    driftThresholdSec: 60,
    recoveryThresholdSec: 10,
    cooldownMin: { gentle: 10, adaptive: 5, strict: 3 },
    maxPerHour: 6,
    maxPerSession: 12,
  };
  const COOLDOWN_MS = 3 * 60_000;
  /** Well under API_CONTRACTS §4.3's two-minute TTL, so an answer cannot be confused with it. */
  const OVERLAY_TTL_GUARD_MS = 30_000;
  /** Enough for the cooldown plus the tick that follows it, twice over. */
  const REPEAT_TIMEOUT_MS = COOLDOWN_MS + 150_000;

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
      wokeOk: wake?.ok === true,
      boot: { before: before ?? null, after: after ?? null },
      // A boot marker written AFTER the stop, by a worker target that was really gone, is
      // the proof. The seq cannot be compared across a `data.deleteAll`, which clears
      // `storage.session` and the marker with it (run 2 of this suite failed here for
      // exactly that reason), so the instant and the empty target list are what is asked.
      realRestart: Number.isInteger(after?.seq) && after?.at > stopAt && targetsAfterStop === 0,
    };
  };

  /**
   * Wipes the stores between sessions so ADR-0010's hourly carry — and the hard ceiling of
   * six deliveries an hour, which no preference can raise — starts each session clean.
   *
   * **The worker is restarted afterwards, and run 1 of this suite is why.** `data.deleteAll`
   * deletes the IndexedDB database, and in run 1 every write after it failed for the rest of
   * the browser session: sessions N and Q delivered their check-ins, counted them and showed
   * their notifications, but wrote no segments and no `InterventionRecord`s at all, and the
   * diag filled with `E_FX_SEGMENT`, `E_FX_INTERVENTION` and `E_CARRY_READ_FAILED`. That is
   * reported as an observation (see the findings) rather than asserted as a defect, because
   * isolating it is not this file's task; what matters here is that a delete-all is not a
   * clean reset inside one worker evaluation, and a restart is.
   */
  const deleteAllBetween = async (label) => {
    const reply = await send("data.deleteAll", { resetPreferences: false });
    await settle();
    const restarted = await restartSw();
    await installCreateSpy(0);
    await settle();
    const after = await readStores();
    check(
      `${label}: the product's own Delete all data emptied the stores and the worker came back, so the next session's hourly cap starts from nothing rather than from the last session's deliveries (ADR-0010's carry)`,
      reply?.ok === true &&
        after.interventions.length === 0 &&
        after.sessions.length === 0 &&
        restarted.realRestart === true &&
        restarted.repinned === true,
      { reply: reply?.ok, interventions: after.interventions.length, restarted },
    );
  };

  // ============================================== the Gentle counterpart, checked once
  // The architect's brief for the B-022 fix claimed a Gentle session shows the sound's
  // ladder sentence at session start, the implementer said it does not and never did —
  // `decidedLevel` is 1 for every non-Strict mode, so `ladderRungs("gentle")` is `[1]`,
  // rung 1 is the notification, and `missingChannels` is empty for every set this product
  // can produce — and the architect asked to be told if this suite ever observed that
  // sentence for a Gentle session. It does not, and this is the observation rather than a
  // repetition of the claim. It costs one session start and stop and no deliveries, so it
  // spends nothing from the hourly ceiling.
  //
  // **Day 17 (D-116):** the code this check used to look for — the Day 16 sound notice,
  // whose sentence read "aren't in this version yet" — is RETIRED (D-114). After today no
  // path can raise it truthfully, so it is gone from the bank and from `NoticeCode`, and
  // its name is written nowhere in this file. The assertion is over the two codes that exist, `sound_disabled` and
  // `overlay_disabled`, and over D-117's widened gate: Gentle is the mode D-117 explicitly
  // leaves alone, and this is where that is measured rather than reasoned about. Its
  // positive control is the sound-off Strict session below, which IS told something by the
  // same two readers at the same moment of its life.
  await writePrefs(
    { ...STRICT_PREFS, overlay: { enabled: true, countdownSec: RIG_COUNTDOWN, showTaskLabel: false } },
    "the Gentle counterpart",
  );
  await pinActive();
  const startedG = await send("session.start", { draft: draftFor("gentle") });
  await settle();
  const snapG = await snapshotOf();
  const panelG = await panel();
  summary.steps.gentleNotice = { notices: (snapG?.notices ?? []).map((n) => n.code), panel: panelG.notices };
  check(
    "the Gentle counterpart / D-117: a GENTLE session raises NO ladder notice at session start — neither `sound_disabled` nor `overlay_disabled`, in the snapshot or in the panel's words — and the widened gate does not change that, because Gentle's ladder is rung 1 and rung 1 is the notification",
    startedG?.ok === true &&
      !(snapG?.notices ?? []).some((n) => n.code === "sound_disabled" || n.code === "overlay_disabled") &&
      !panelG.notices.includes(bank["notice.sound_disabled"]) &&
      !panelG.notices.includes(bank["notice.overlay_disabled"]),
    summary.steps.gentleNotice,
  );
  const stoppedG = await send("session.stop", {});
  await settle();
  check("the Gentle counterpart: that session stops cleanly", stoppedG?.ok === true, stoppedG);

  // =============================== B-024 / D-112: two sessions in ONE worker lifetime ====
  // The independent review found that `lastObservation` had one writer and was never reset,
  // so a second session in the same worker lifetime would compute the overlay's availability
  // from the FIRST session's page. Before the fix the two sessions differ; after it the
  // second behaves exactly like the first. Both sessions here deliver nothing, so this costs
  // no part of the hourly ceiling, and crucially there is NO worker restart between them.
  await writePrefs(
    { ...STRICT_PREFS, overlay: { enabled: true, countdownSec: RIG_COUNTDOWN, showTaskLabel: false } },
    "B-024, two sessions in one worker lifetime",
  );
  await pinActive();
  const bootBeforePair = await readBoot();
  const startedB1 = await send("session.start", { draft: draftFor("strict") });
  await settle();
  const noticesB1 = {
    snapshot: ((await snapshotOf())?.notices ?? []).map((n) => n.code),
    panel: (await panel()).notices,
  };
  await send("session.stop", {});
  await settle();
  const startedB2 = await send("session.start", { draft: draftFor("strict") });
  await settle();
  const noticesB2 = {
    snapshot: ((await snapshotOf())?.notices ?? []).map((n) => n.code),
    panel: (await panel()).notices,
  };
  await send("session.stop", {});
  await settle();
  const bootAfterPair = await readBoot();
  summary.steps.sameWorkerPair = {
    boot: { before: bootBeforePair ?? null, after: bootAfterPair ?? null },
    first: noticesB1,
    second: noticesB2,
  };
  // The control. If Chrome idled the worker out between the two starts, the second session
  // began on a fresh `lastObservation` for a reason that has nothing to do with the fix, and
  // this pair would prove nothing — so the boot sequence is asserted to be the SAME, and a
  // restart fails this check loudly instead of letting the pair pass quietly.
  check(
    "B-024 / D-112 (the control): both sessions of the pair really ran in ONE worker lifetime — the boot sequence did not change between them, so a fresh observation in the second cannot be a restart's doing",
    Number.isInteger(bootBeforePair?.seq) && bootBeforePair?.seq === bootAfterPair?.seq,
    summary.steps.sameWorkerPair.boot,
  );
  check(
    "B-024 / D-112: a SECOND Strict session started in the same worker lifetime raises exactly the notices the first one did — `lastObservation` no longer carries the previous session's page into the new session's channel decision — and since Day 17 that set is EMPTY for both, because nothing in this build's ladder is missing",
    startedB1?.ok === true &&
      startedB2?.ok === true &&
      JSON.stringify(noticesB2.snapshot) === JSON.stringify(noticesB1.snapshot) &&
      JSON.stringify(noticesB2.panel) === JSON.stringify(noticesB1.panel) &&
      // Pinned as well as compared. Two equal sets are equal whatever is in them, so the
      // emptiness is asserted rather than left implied: a stale observation that produced
      // the SAME wrong notice in both sessions would satisfy the equality above on its own,
      // and since D-117 the gate opens in more cases than it used to (D-119's note that the
      // window B-024 lived in is now live).
      noticesB1.snapshot.length === 0 &&
      noticesB2.snapshot.length === 0 &&
      !noticesB2.snapshot.includes("overlay_disabled"),
    summary.steps.sameWorkerPair,
  );

  // ============================ session D: the sound switched OFF (D-114, D-115, D-117) ==
  // The one user Day 17 does NOT dissolve D-109 for, and the positive control for session
  // S's silence below. One preference differs between the two sessions — `prefs.sound.
  // enabled` — and they are read by the same two readers at the same moment of a session's
  // life, so "session S is told nothing" is a measurement rather than a reader that cannot
  // see. Start and stop, no deliveries, nothing spent from the hourly ceiling.
  //
  // **Three things have to be true at once for this sentence to be the right one, and each
  // is asserted rather than assumed:**
  //
  //  1. `prefs.sound.enabled` is really **false** — and really false *in the worker*. A
  //     fixture that expects `sound_disabled` while leaving the preference at its default
  //     asserts a sentence the product will not say: `ladderNotice`'s sound branch needs
  //     `!enabled.sound` (D-114), because the sentence claims the user turned it off. The
  //     unit suites had exactly this fault. `writePrefs` reads the value back through
  //     `prefs.get` — a real round trip through the router, answered by the worker — and
  //     the worker's own view of `storage.local` is read a second time below, after the
  //     wait that `storage.local.onChanged` needs to reach the cached `soundPrefs` in
  //     `src/shell/adapters/channelFacts.ts`, which `sw.ts`'s listener refreshes.
  //  2. The **overlay** preference is ON. D-115 ruled that the sentence names the highest
  //     rung the user has given up, so overlay-off-and-sound-off would say `overlay_disabled`
  //     and this check would be measuring the other branch.
  //  3. It arrives **at session start, before any check-in** (D-117). This is the timing
  //     the fix changed, not just the wording: under the old top-rung gate, rung 3 was
  //     reachable here, the gate was false, and this user heard nothing until a rung-2
  //     repeat had already been delivered as rung 1 — warned after a check-in had arrived
  //     wrong. `policy.sessionCount === 0` is asserted beside the notice so that "early"
  //     is part of the check and not part of the prose.
  await writePrefs(
    {
      ...STRICT_PREFS,
      overlay: { enabled: true, countdownSec: RIG_COUNTDOWN, showTaskLabel: false },
      sound: { enabled: false, tone: "chime", volume: 0.5 },
    },
    "session D, strict, overlay on, SOUND OFF",
  );
  // `sw.ts`'s `storage.local.onChanged` listener refreshes the cached channel facts
  // (`channelFacts.ts`) asynchronously, and the notice below is decided from that cached
  // value on the session's very first input. Session Q waits five seconds for the same reason, and for
  // the same reason: whatever is measured after the wait is the product's answer and not
  // the harness's race.
  await sleep(5_000);
  const soundPrefInWorker = await swEvalRaw(`chrome.storage.local.get("prefs").then((g) => g.prefs?.sound ?? null)`);
  check(
    "session D (the fixture, not the product): `prefs.sound.enabled` is really false where the worker reads it — asserted in the worker's own `storage.local`, after the wait `onChanged` needs, because a fixture that only renames the expected string asserts a sentence the product will not say",
    soundPrefInWorker?.enabled === false,
    { soundInWorker: soundPrefInWorker },
  );
  await pinActive();
  const startedD = await send("session.start", { draft: draftFor("strict") });
  await settle();
  const snapD = await snapshotOf();
  const panelD = await panel();
  const stateD = await activeState();
  const ladderD = (snapD?.notices ?? []).filter((n) => n.code === "sound_disabled" || n.code === "overlay_disabled");
  summary.steps.soundOffNotice = {
    notices: (snapD?.notices ?? []).map((n) => n.code),
    panel: panelD.notices,
    sessionCount: stateD?.policy?.sessionCount ?? null,
    soundInWorker: soundPrefInWorker,
    diag: await diagOf().then((d) => (Array.isArray(d) ? d.map((e) => e.code ?? e) : d)),
  };
  check(
    "D-114 / D-115: a Strict session whose SOUND is switched off, with the overlay on, is told `sound_disabled` — exactly one ladder sentence, the sound's, and it reaches the panel in the bank's own words (\u201cCheck-in sounds are turned off\u2026\u201d) rather than the retired \u201caren't in this version yet\u201d",
    startedD?.ok === true &&
      ladderD.length === 1 &&
      ladderD[0]?.code === "sound_disabled" &&
      panelD.notices.includes(bank["notice.sound_disabled"]),
    summary.steps.soundOffNotice,
  );
  check(
    "D-117 (the TIMING, which is what the gate fix changed): that sentence is already standing before this session has delivered anything — `sessionCount` is 0, so the sound-off user is warned BEFORE their first check-in rather than after one has arrived without its sound",
    ladderD[0]?.code === "sound_disabled" && (stateD?.policy?.sessionCount ?? 0) === 0,
    { sessionCount: stateD?.policy?.sessionCount ?? null, notices: summary.steps.soundOffNotice.notices },
  );
  const stoppedD = await send("session.stop", {});
  await settle();
  check("session D: that session stops cleanly", stoppedD?.ok === true, stoppedD);
  // **The worker has to go, and this is not bookkeeping.** `addNotice` is idempotent by code
  // and the engine's `notices` array belongs to the ENGINE, not to the session: nothing
  // clears it when a session stops, so `sound_disabled` would still be in every snapshot
  // session S published and session S's "nothing at all" would fail for session D's reason
  // rather than for the product's. `deleteAllBetween` restarts the worker, which is the only
  // thing that empties that array (a restart does not re-seed notices from the snapshot —
  // `seedFromSnapshot` reads `lastSummaryId` and nothing else). It also resets the hourly
  // carry, which session S needs anyway.
  await deleteAllBetween("session D → S");

  // ====================================================================== session S
  // §8.1 and §8.10: a real level-3 decision really puts this overlay on the drifted page,
  // and the record names the channel that carried it.
  await installCreateSpy(0);
  const prefsS = await writePrefs(
    {
      ...STRICT_PREFS,
      overlay: { enabled: true, countdownSec: RIG_COUNTDOWN, showTaskLabel: false },
      // Put back on explicitly, and read back by `writePrefs`. Session D above turned it
      // off, and everything session S asserts — no notice at session start, a rung-2
      // delivery that is not clamped — is a statement about a build whose sound is ON.
      sound: { enabled: true, tone: "chime", volume: 0.5 },
    },
    "session S, strict, overlay on, sound on",
  );
  // The same five seconds, for the same listener, now in the other direction: a stale
  // `false` in the cached `soundPrefs` would raise `sound_disabled` on session S's first input, and
  // `addNotice` is idempotent, so nothing would ever take it back.
  await sleep(5_000);
  const soundPrefForS = await swEvalRaw(`chrome.storage.local.get("prefs").then((g) => g.prefs?.sound ?? null)`);
  check(
    "session S (the fixture): the sound is back ON where the worker reads it, so what session S measures about a build with a deliverable rung 2 is about a build with a deliverable rung 2",
    soundPrefForS?.enabled === true,
    { soundInWorker: soundPrefForS },
  );
  const grant = await swEvalRaw(
    `Promise.all([
       chrome.permissions.contains({origins: ["http://${IRRELEVANT_HOST}/*"]}).catch(() => "threw"),
       chrome.permissions.getAll().then((p) => p.origins ?? []),
     ]).then(([held, origins]) => ({held, origins}))`,
  );
  summary.steps.permission = grant;
  check(
    "variance 1, asserted rather than assumed: the variant build really holds the host permission for the page this run drifts to, through chrome.permissions.contains — the same call inject.ts makes",
    grant?.held === true,
    grant,
  );
  await pinActive();
  const startedS = await send("session.start", { draft: draftFor("strict") });
  const sessionS = startedS?.data?.sessionId;
  check("session S: a Strict session starts from the panel", startedS?.ok === true && typeof sessionS === "string", {
    ok: startedS?.ok,
    error: startedS?.error,
  });
  if (typeof sessionS !== "string") throw new Error("session S did not start");
  await settle();
  const snapS0 = await snapshotOf();
  const panelNoticesS0 = (await panel()).notices;
  summary.steps.sessionStartNotice = { notices: snapS0?.notices ?? [], panel: panelNoticesS0 };
  // **THE SIXTH NAMED SKIP, NOW A REAL CHECK (D-113 → D-116).**
  //
  // The history, because it is the reason this line is trustworthy. This check originally
  // asserted that NO ladder notice is raised here, on D-101's "the path that must not
  // break". It measured the now-retired sound notice in runs 1 to 5 of the Day 16 suite and
  // was reported as a defect; the author was told not to retarget it and did not, which was
  // right (D-102, D-113). The architect ruled that the sentence was **true** for a build
  // with no sound, retargeted the check to "exactly one ladder sentence, the sound's", and
  // recorded the original expectation as the sixth named skip with the words "this becomes
  // a real check on Day 17".
  //
  // This is Day 17. The build has a sound, the preference is on (asserted above, in the
  // worker), and the overlay is on and working — so `missingChannels(ladderRungs("strict"),
  // channels)` is **empty**, the gate D-117 widened has nothing to open on, and the honest
  // assertion is the one that was always owed: **no ladder notice at all**, in the snapshot
  // or in the panel's words, and no diag code either (AUDIO_SPEC §6.5).
  //
  // Its positive control is session D above: the same snapshot reader, the same panel
  // reader, the same mode, the same moment of the session's life, one preference flipped —
  // and it reported `sound_disabled`. Without that pair this would be a check that cannot
  // distinguish "nothing was raised" from "nothing can be read".
  const notesS0 = (snapS0?.notices ?? []).filter((n) => n.code === "overlay_disabled" || n.code === "sound_disabled");
  const diagS0 = await diagOf().then((d) => (Array.isArray(d) ? d.map((e) => e.code ?? e) : []));
  summary.steps.sessionStartNotice.diag = diagS0;
  check(
    "D-101 / D-116 / AUDIO_SPEC §6.5 (the sixth named skip of the Day 16 run, now measured): with the sound in the build, the sound preference ON and the overlay on and working, Strict's ladder has no hole — so this session is told NOTHING at session start: no ladder notice in the snapshot, none in the panel's words",
    notesS0.length === 0 &&
      !panelNoticesS0.includes(bank["notice.sound_disabled"]) &&
      !panelNoticesS0.includes(bank["notice.overlay_disabled"]),
    summary.steps.sessionStartNotice,
  );
  check(
    "D-116 / AUDIO_SPEC §6.5: and no diag code either — `tellAboutLadder` pushes `E_SOUND_CHANNEL_ABSENT` / `E_OVERLAY_CHANNEL_ABSENT` for a gap it has no true sentence for, and there is no gap, so the silence is the gate's and not a sentence that was merely suppressed",
    !diagS0.some((c) => String(c) === "E_SOUND_CHANNEL_ABSENT"),
    { diag: diagS0 },
  );
  const driveS = await driveToDrifted("session S", prefsS.driftThresholdSec * 1_000);
  const drifted = await driftedPage();
  check("session S: the drifted tab is drivable, so the overlay can be observed where it lands", drifted !== null);
  let sCdp = null;
  const sLife = [];
  if (drifted !== null) {
    sCdp = await drifted.createCDPSession();
    await sCdp.send("DOM.enable");
    await watchHostElement(drifted);
  }
  // Three check-ins: level 1, then the rung-2 repeat — which from Day 17 is **delivered**
  // rather than clamped — then rung 3, the overlay. The Strict cooldown floor of three
  // minutes is enforced by core itself, so this really does take the time it takes.
  const firstS = await waitForDelivery(1, 200_000);
  check(
    "session S: the first check-in of the Strict session is delivered and counted",
    firstS.ok === true && firstS.value?.policy?.level === 1,
    { waitedMs: firstS.waitedMs, policy: firstS.value?.policy },
  );
  const secondS = await waitForDelivery(2, REPEAT_TIMEOUT_MS);
  check(
    'session S / D-116: the repeat Strict decides at rung 2 is delivered AT LEVEL 2 — it no longer clamps, because `"sound"` is in the deliverable set for the first time since Day 03 (ADR-0009, AUDIO_SPEC §1)',
    secondS.ok === true && secondS.value?.policy?.level === 2,
    { waitedMs: secondS.waitedMs, level: secondS.value?.policy?.level, policy: secondS.value?.policy },
  );
  // Watch for the overlay from here: the record it belongs to and the page it lands on.
  const pendingSeen = [];
  const decisionsSeen = [];
  const watcher = setInterval(() => {
    void (async () => {
      const p = await overlayPendingOf().catch(() => null);
      if (p !== null && !pendingSeen.some((x) => x.nonce === p.nonce)) pendingSeen.push({ ...p, seenAt: Date.now() });
      // The DECISION, which is persisted nowhere else: `ActiveState.pending` carries the
      // level and `clampedFrom` until `confirm` settles it. This is what tells a level-3
      // decision whose overlay was then refused (level 3, no clampedFrom, a refusal code
      // in the diag) apart from a decision that never reached rung 3 because the channel
      // was already absent when it was made (level 1 with clampedFrom 3).
      const st = await activeState().catch(() => null);
      const d = st?.pending;
      if (d !== undefined && !decisionsSeen.some((x) => x.interventionId === d.interventionId))
        decisionsSeen.push({ interventionId: d.interventionId, level: d.level, clampedFrom: d.clampedFrom ?? null });
    })();
  }, 300);
  const thirdS = await waitForDelivery(3, REPEAT_TIMEOUT_MS);
  // Short on purpose: AC-05's "a button clicked during the countdown" has to be driven
  // INSIDE the configured seconds, so everything slow is done after the interaction below.
  await sleep(1_200);
  clearInterval(watcher);
  if (drifted !== null) sLife.push(...(await drifted.evaluate(() => window.__fbLife ?? [])));
  const recordsS = await interventionsOf(sessionS);
  const levelThree = recordsS.find((r) => r.level === 3);
  const onPage = sLife.filter((e) => e.present === true);
  // The life, computed so that "it is still up" is a reading and not a gap: the first
  // appearance, then the first disappearance AFTER it. Before ADR-0011 there always was
  // one, 6–21 ms later; now there should be none until the user answers.
  const upAt = onPage[0]?.at ?? null;
  const downAt = upAt === null ? null : (sLife.find((e) => e.present === false && e.at >= upAt)?.at ?? null);
  const readAt = Date.now();
  const lifetimeMs = upAt === null ? null : downAt === null ? null : downAt - upAt;
  const stillUpAfterMs = upAt === null || downAt !== null ? null : readAt - upAt;
  const channelInputsS = await swEvalRaw(
    `Promise.all([
       chrome.storage.local.get("prefs").then((g) => g.prefs?.overlay ?? null),
       chrome.permissions.contains({origins: ["http://${IRRELEVANT_HOST}/*"]}).catch(() => "threw"),
       chrome.permissions.contains({origins: ["https://${IRRELEVANT_HOST}/*"]}).catch(() => "threw"),
     ]).then(([overlayPrefs, http, https]) => ({overlayPrefs, http, https}))`,
  );
  summary.steps.sessionS = {
    waitedMs: thirdS.waitedMs,
    policy: thirdS.value?.policy,
    decisionsSeen,
    channelInputs: channelInputsS,
    hardening: await hardening(),
    diag: await diagOf().then((d) => (Array.isArray(d) ? d.map((e) => e.code ?? e) : d)),
    records: recordsS.map((r) => ({ level: r.level, deliveredVia: r.deliveredVia, response: r.response })),
    overlayPendingSeen: pendingSeen,
    hostElementLife: sLife,
    lifetimeMs,
    stillUpAfterMs,
  };
  // The decision is read from the record, not from the poller: `pending` carries the level
  // and is settled by `confirm` within milliseconds of the overlay going up, so no poller at
  // a practical interval sees it (run 2 of this suite saw none of the three). The record's
  // `level` IS `pending.level` — the reducer copies it on confirm — so a record at level 3
  // is the decision, and a clamped rung 3 would have produced a lower-level record like the
  // two before it. The channel inputs are read back beside it so that a clamp, if one
  // happened, could be attributed rather than guessed.
  //
  // **D-116: the levels below are 1, 2, 3 and not 1, 1, 3.** Day 15 and Day 16 both wrote
  // this as "the two repeats before it were delivered at level 1", which was the shape of a
  // ladder with a hole at rung 2. With the sound in the set the ladder has no hole, so the
  // whole ladder is walked for the first time: the assertion is now that the three records
  // of one episode read 1, 2 and 3.
  check(
    "§8.1 / AC-05 / D-116 (the decision): with the overlay switched on, the host permission held and the sound deliverable, a Strict episode walks its WHOLE ladder — the three records of this episode are level 1, level 2 and level 3, and the rung-3 check-in is not clamped",
    levelThree !== undefined &&
      recordsS.length === 3 &&
      [...recordsS.map((r) => r.level)].sort().join(",") === "1,2,3" &&
      channelInputsS?.overlayPrefs?.enabled === true &&
      channelInputsS?.http === true,
    { records: summary.steps.sessionS.records, channelInputs: channelInputsS, pendingSeenByPoller: decisionsSeen },
  );
  // AUDIO_SPEC §6.1 on the real path, and §6's limit observed: what is asserted is what
  // the record says carried the check-in, which the shell writes from the offscreen
  // document's own answer (`ok: true` means a tone was scheduled on a context that was
  // `running`) and never from the decided level (D-088, D-093). It is NOT an assertion that
  // anything was audible: a test cannot hear, and §6 makes that an owner check. The skip at
  // the end of this file says so in those words.
  const levelTwoS = recordsS.find((r) => r.level === 2);
  check(
    '§8.10 / D-088 / AUDIO_SPEC §6.1: the level-2 record names the channel that carried it — `deliveredVia` contains "sound" because the offscreen document answered that a tone was scheduled on a running context, with the notification beside it, and it does NOT claim the overlay',
    levelTwoS?.deliveredVia?.includes("sound") === true &&
      levelTwoS?.deliveredVia?.includes("notification") === true &&
      levelTwoS?.deliveredVia?.includes("overlay") === false,
    { record: levelTwoS ?? null, allRecords: summary.steps.sessionS.records },
  );
  check(
    "§8.1 / AC-05: the third check-in of a Strict episode really is decided at level 3 and the overlay really goes onto the drifted page — the host element appears in that page's own DOM, observed by the page itself",
    thirdS.ok === true && levelThree !== undefined && onPage.length >= 1,
    summary.steps.sessionS,
  );
  check(
    '§8.10 / D-088 / D-093: the level-3 record names the channel that carried it — `deliveredVia` contains "overlay" because the overlay really ran, and the notification beside it',
    levelThree?.deliveredVia?.includes("overlay") === true &&
      levelThree?.deliveredVia?.includes("notification") === true,
    { record: levelThree ?? null },
  );
  // The nonce record itself cannot be read back here: it is written before call 2 and
  // consumed or forgotten within milliseconds (see the lifetime check below), and a poller
  // at any practical interval misses it. What IS observable on the real path is that the
  // real overlay mounted — which call 2 can only achieve through the setter — and that the
  // page it mounted in still cannot see the channel. The record's own shape is unit-tested.
  const realPathChannel =
    drifted === null
      ? null
      : await drifted.evaluate(() => ({
          expandoVisible: "fbOverlayConfig" in document,
          descriptor: String(Object.getOwnPropertyDescriptor(document, "fbOverlayConfig")),
        }));
  check(
    "§8.9 on the REAL path: the overlay the service worker injected mounted through the setter — which is the only route call 2 has — and the page it mounted in still cannot see `document.fbOverlayConfig`",
    onPage.length >= 1 && realPathChannel?.expandoVisible === false && realPathChannel?.descriptor === "undefined",
    { channel: realPathChannel, pendingRecordSeenByPoller: pendingSeen.length },
  );
  // The lifetime. OVERLAY_SPEC §4 / D-092 say the overlay waits: at zero the line changes
  // and it stays up, and it self-dismisses only at `overlay.pending.expiresAt` — two
  // minutes. Whatever this measures is reported as measured.
  const stillUpAfterConfirm = sLife.length > 0 && sLife[sLife.length - 1]?.present === true;
  check(
    '§8.1 / AC-05 / D-092: the overlay a real level-3 delivery put on the page is STILL THERE once the intervention has been confirmed — it waits for the user ("Ready when you are.") rather than vanishing with its own delivery',
    stillUpAfterConfirm === true,
    { life: sLife, lifetimeMs, lastState: sLife[sLife.length - 1] ?? null },
  );
  note(
    "THE MEASURED LIFE OF THE OVERLAY ON THE PAGE (ADR-0011's whole subject): " +
      (lifetimeMs !== null
        ? `it was removed ${lifetimeMs} ms after it appeared, with nobody having answered it.`
        : stillUpAfterMs !== null
          ? `still on the page ${stillUpAfterMs} ms after it appeared and after its own \`confirm\` had settled, waiting for the user.`
          : "not measured — the overlay never appeared.") +
      " Before ADR-0011 this read 21 ms, 6 ms and 8 ms across three runs.",
  );
  // =================== AC-05's three interaction bullets, THROUGH THE PRODUCT ==========
  // Until ADR-0011 these could only be driven on a hand-mounted overlay, because the real
  // one was gone in 6–21 ms. They are driven here on the overlay a real rung-3 delivery
  // put on a real drifted page, with real trusted input from the browser, and they settle
  // a real `InterventionRecord`.
  const ac05 = { countdown: null, chooserOpened: null, responseAfterChooserClick: null, atZero: null, escape: null };
  if (sCdp !== null && onPage.length >= 1) {
    const view = await readOverlay(sCdp);
    ac05.countdown = (/class="count"[^>]*>(\d+)</.exec(view.html ?? "") ?? [])[1] ?? null;
    check(
      "§8.1 / AC-05 (1 of 3, through the product): the overlay a real level-3 delivery put on the drifted page shows the CONFIGURED countdown, counting down from 7",
      view.present === true && Number(ac05.countdown) > 0 && Number(ac05.countdown) <= RIG_COUNTDOWN,
      { countdown: ac05.countdown, shadowRootType: view.shadowRootType },
    );
    // A click DURING the countdown, on the real overlay: "Take a break" opens the overlay's
    // own chooser, which is an effect that does not settle the intervention — so the same
    // overlay can then be watched to zero and dismissed with Escape.
    const breakBox = await buttonBox(sCdp, bank["action.break"]);
    if (breakBox !== null) await trustedClick(sCdp, breakBox);
    await sleep(400);
    const afterClick = await readOverlay(sCdp);
    ac05.chooserOpened = /<div class="chooser"(?![^>]*hidden)/.test(afterClick.html ?? "");
    ac05.countdownAtClick = (/class="count"[^>]*>(\d+)</.exec(afterClick.html ?? "") ?? [])[1] ?? null;
    const midRecords = await interventionsOf(sessionS);
    ac05.responseAfterChooserClick = midRecords.find((r) => r.level === 3)?.response ?? null;
    check(
      "§8.1 / AC-05 (2 of 3, through the product): a trusted click DURING the countdown is acted on — the overlay's own break chooser opens, the countdown is still running, and the intervention is not settled by it (the countdown is a display, not a gate)",
      ac05.chooserOpened === true &&
        Number(ac05.countdownAtClick) > 0 &&
        ac05.responseAfterChooserClick === null &&
        afterClick.present === true,
      ac05,
    );
    // Past zero on the real overlay.
    const mountAt = onPage[0]?.at ?? Date.now();
    await sleep(Math.max(0, mountAt + (RIG_COUNTDOWN + 3) * 1_000 - Date.now()));
    const zeroView = await readOverlay(sCdp);
    const lifeAtZero = await drifted.evaluate(() => window.__fbLife ?? []);
    ac05.atZero = {
      count: (/class="count"[^>]*>(\d+)</.exec(zeroView.html ?? "") ?? [])[1] ?? null,
      doneLine: (zeroView.html ?? "").includes(bank["overlay.countdownDone"]),
      present: zeroView.present,
      upForMs: Date.now() - mountAt,
      life: lifeAtZero,
    };
    check(
      '§8.1 / AC-05 (3 of 3, through the product) / D-092: at zero the real overlay\'s line becomes "Ready when you are." and the overlay IS STILL ON THE PAGE, seconds after its own `confirm` settled — the delivery no longer destroys itself',
      ac05.atZero.count === "0" && ac05.atZero.doneLine === true && zeroView.present === true,
      ac05.atZero,
    );
    // Escape, and the record it writes. This is also the POSITIVE CONTROL for the "not
    // settled by the chooser click" assertion above: the same reader, the same overlay and
    // the same record do show a response once one is really given, so that check cannot be
    // passing because nothing could ever have been read.
    await trustedEscape(sCdp);
    await sleep(1_500);
    const afterEscape = await readOverlay(sCdp);
    const finalRecords = await interventionsOf(sessionS);
    const finalThree = finalRecords.find((r) => r.level === 3);
    ac05.escape = {
      present: afterEscape.present,
      response: finalThree?.response ?? null,
      respondedAt: finalThree?.respondedAt ?? null,
      life: await drifted.evaluate(() => window.__fbLife ?? []),
    };
    check(
      "§8.1 / AC-05 / T13 (through the product): a trusted Escape on the real overlay takes it off the page and records `dismissed` against the real intervention — and this is the control that makes check 2 of 3 mean something, since the same reader DID see a response once one was given",
      afterEscape.present === false && ac05.escape.response === "dismissed",
      ac05.escape,
    );
  } else {
    check("§8.1 / AC-05 through the product: the real overlay could be driven at all", false, {
      sCdp: sCdp !== null,
      onPage: onPage.length,
    });
  }
  summary.steps.ac05 = ac05;

  const stoppedS = await send("session.stop", {});
  await settle();
  check("session S: the session stops cleanly", stoppedS?.ok === true, stoppedS);
  await closeWindow(driveS.win.id);
  await deleteAllBetween("session S → N");

  // ====================================================================== sessions P and A
  // ADR-0011 / OVERLAY_SPEC §2.1 name exactly three events that end an overlay: the person
  // answers it, the clock answers for them, or the session stops being ACTIVE. Session S
  // drove the first (Escape). These two drive the third and the other half of the first —
  // an answer given on a DIFFERENT surface — because those are the paths the fix added and
  // the paths a test can reach. Each is a check about something NOT happening (an overlay
  // coming down; a dismissal NOT being written over a real answer), so each carries its own
  // positive control.
  //
  // One session each, rather than two episodes in one, because the hard ceiling of six
  // deliveries an hour (`HARD_MAX_PER_HOUR`, which no preference can raise) allows exactly
  // two rung-3 overlays per hour and a second episode would depend on a recovery landing.

  /** Drives a fresh Strict session to a standing rung-3 overlay. Returns null if it cannot. */
  const driveToStandingOverlay = async (label) => {
    await writePrefs(
      { ...STRICT_PREFS, overlay: { enabled: true, countdownSec: RIG_COUNTDOWN, showTaskLabel: false } },
      `${label}, strict, overlay on`,
    );
    await pinActive();
    const started = await send("session.start", { draft: draftFor("strict") });
    const sessionId = started?.data?.sessionId;
    check(`${label}: a Strict session starts`, started?.ok === true && typeof sessionId === "string", {
      ok: started?.ok,
      error: started?.error,
    });
    if (typeof sessionId !== "string") return null;
    const drive = await driveToDrifted(label, STRICT_PREFS.driftThresholdSec * 1_000);
    const target = await driftedPage();
    let cdp = null;
    if (target !== null) {
      cdp = await target.createCDPSession();
      await cdp.send("DOM.enable");
      await watchHostElement(target);
    }
    await waitForDelivery(1, 200_000);
    await waitForDelivery(2, REPEAT_TIMEOUT_MS);
    const third = await waitForDelivery(3, REPEAT_TIMEOUT_MS);
    await sleep(2_000);
    const view = cdp === null ? { present: false } : await readOverlay(cdp);
    const records = await interventionsOf(sessionId);
    // The positive control for both sessions below: the overlay really is standing, with a
    // real level-3 record behind it, BEFORE the thing that is supposed to take it down. A
    // check that an overlay "came down" is worth nothing if it was never up.
    check(
      `${label}: the rung-3 overlay is standing on the drifted page before the removal under test — the control without which "it came down" proves nothing`,
      third.ok === true && view.present === true && records.some((r) => r.level === 3),
      { delivered: third.ok, present: view.present, levels: records.map((r) => r.level) },
    );
    return { sessionId, drive, target, cdp, standing: view.present === true, records };
  };

  // ---- session P: the session stops being ACTIVE (ADR-0011's third event) -------------
  const pSession = await driveToStandingOverlay("session P");
  if (pSession !== null) {
    const pausedReply = await send("session.pause", {});
    await sleep(2_500);
    const afterPause = pSession.cdp === null ? { present: null } : await readOverlay(pSession.cdp);
    const pRecords = await interventionsOf(pSession.sessionId);
    const pThree = pRecords.find((r) => r.level === 3);
    const pState = await activeState();
    summary.steps.sessionP = {
      pauseReply: pausedReply?.ok ?? null,
      sessionState: pState?.session?.state ?? null,
      overlayPresentAfterPause: afterPause.present,
      overlayPendingAfterPause: await overlayPendingOf(),
      record: pThree === undefined ? null : { level: pThree.level, response: pThree.response ?? null },
      life: pSession.target === null ? null : await pSession.target.evaluate(() => window.__fbLife ?? []),
    };
    check(
      "ADR-0011 / OVERLAY_SPEC §2.1: a session that stops being ACTIVE takes its overlay off the page — the user paused, so the question goes with the session",
      pausedReply?.ok === true &&
        pState?.session?.state === "PAUSED" &&
        afterPause.present === false &&
        summary.steps.sessionP.overlayPendingAfterPause === null,
      summary.steps.sessionP,
    );
    check(
      "ADR-0011: and NOTHING is recorded for it — a removal the state asked for is not an answer, so the intervention carries no `dismissed` the user never gave. (The control for this reading is session S, where the same reader on the same field DID see `dismissed` after a real Escape.)",
      pThree !== undefined && pThree.response === undefined,
      summary.steps.sessionP.record,
    );
    const stoppedP = await send("session.stop", {});
    await settle();
    check("session P: the session stops cleanly", stoppedP?.ok === true, stoppedP);
    await closeWindow(pSession.drive.win.id);
  }
  await deleteAllBetween("session P → A");

  // ---- session A: answered on another surface (ADR-0011's other half) -----------------
  const aSession = await driveToStandingOverlay("session A");
  if (aSession !== null) {
    const snapA = await snapshotOf();
    const checkInId = snapA?.session?.checkIn?.interventionId ?? null;
    const answeredAt = Date.now();
    // The side panel's own route — `intervention.respond` through the router, the command
    // the panel's button sends — for the intervention the overlay is standing for. Nothing
    // here touches the overlay: the point is that answering elsewhere closes it.
    const respondReply = await send("intervention.respond", { interventionId: checkInId, response: "continue" });
    await sleep(2_500);
    const afterAnswer = aSession.cdp === null ? { present: null } : await readOverlay(aSession.cdp);
    // Attribution: the session must still be ACTIVE, or the removal would be `removeStale`'s
    // doing rather than the answer's, and this check would be measuring the other path.
    const aState = await activeState();
    const aRecords = await interventionsOf(aSession.sessionId);
    const aThree = aRecords.find((r) => r.level === 3);
    summary.steps.sessionA = {
      checkInId,
      respondReply: respondReply?.ok ?? respondReply,
      snapshotLevel: snapA?.session?.checkIn?.level ?? null,
      sessionStateAfterAnswer: aState?.session?.state ?? null,
      overlayPresentAfterAnswer: afterAnswer.present,
      overlayPendingAfterAnswer: await overlayPendingOf(),
      record:
        aThree === undefined
          ? null
          : { level: aThree.level, response: aThree.response ?? null, respondedAt: aThree.respondedAt ?? null },
      answeredAt,
      life: aSession.target === null ? null : await aSession.target.evaluate(() => window.__fbLife ?? []),
    };
    check(
      "ADR-0011 / D-104: an intervention answered from ANOTHER surface — the side panel's own `intervention.respond`, for the very intervention the overlay is standing for — takes the overlay off the page, so the page is not left asking a question that has been answered",
      respondReply?.ok === true &&
        typeof checkInId === "string" &&
        aState?.session?.state === "ACTIVE" &&
        afterAnswer.present === false &&
        summary.steps.sessionA.overlayPendingAfterAnswer === null,
      summary.steps.sessionA,
    );
    check(
      "ADR-0011 / D-104: and the record carries the answer the user really gave — `continue` from the panel, NOT a `dismissed` written over it by the removal, and timed to the answer rather than to a later TTL",
      aThree?.response === "continue" &&
        typeof aThree?.respondedAt === "number" &&
        aThree.respondedAt - answeredAt < OVERLAY_TTL_GUARD_MS,
      summary.steps.sessionA.record,
    );
    const stoppedA = await send("session.stop", {});
    await settle();
    check("session A: the session stops cleanly", stoppedA?.ok === true, stoppedA);
    await closeWindow(aSession.drive.win.id);
  }
  await deleteAllBetween("session A → N");

  // ====================================================================== session N
  // §8.5 / T9 through the product: the document is replaced BETWEEN the two injection
  // calls, from inside a wrapper on `chrome.scripting.executeScript`, so the race is
  // opened deliberately instead of waited for.
  await writePrefs(
    { ...STRICT_PREFS, overlay: { enabled: true, countdownSec: RIG_COUNTDOWN, showTaskLabel: false } },
    "session N, strict, overlay on",
  );
  const raceWrapper = await swEvalRaw(
    `(async () => {
      if (globalThis.__fbRealExec === undefined)
        globalThis.__fbRealExec = chrome.scripting.executeScript.bind(chrome.scripting);
      const real = globalThis.__fbRealExec;
      globalThis.__fbRaceLog = [];
      chrome.scripting.executeScript = async (details) => {
        const isCall1 = Array.isArray(details?.files) && details.files.includes("overlay.js");
        let out;
        try {
          out = await real(details);
        } catch (e) {
          // Call 2 against a document that has gone REJECTS, which is the whole point of
          // T9 — so the rejection is recorded here before it is passed on. Run 2 of this
          // suite logged nothing for call 2 because this wrapper rethrew first.
          globalThis.__fbRaceLog.push({call: isCall1 ? 1 : 2, rejected: String(e?.message ?? e), at: Date.now()});
          throw e;
        }
        if (isCall1) {
          const tabId = details?.target?.tabId;
          const tab = await chrome.tabs.get(tabId).catch(() => null);
          globalThis.__fbRaceLog.push({call: 1, documentId: out?.[0]?.documentId, at: Date.now()});
          // The navigation T9 is about, landed deliberately in the window between the two
          // calls, and awaited so that call 2 is guaranteed to meet a replaced document.
          if (tab !== null) {
            await chrome.tabs.update(tabId, {url: (tab.url ?? "") + "&nav=1"}).catch(() => null);
            await new Promise((r) => setTimeout(r, 1500));
            globalThis.__fbRaceLog.push({navigated: true, at: Date.now()});
          }
        } else {
          globalThis.__fbRaceLog.push({call: 2, result: out?.[0]?.result ?? null, at: Date.now()});
        }
        return out;
      };
      return {wrapped: chrome.scripting.executeScript !== real};
    })()`,
  );
  check(
    "variance 6: the harness can open T9's window deliberately — a wrapper that navigates the tab after call 1 and before call 2, with the real executeScript called through",
    raceWrapper?.wrapped === true,
    raceWrapper,
  );
  await pinActive();
  const startedN = await send("session.start", { draft: draftFor("strict") });
  const sessionN = startedN?.data?.sessionId;
  check("session N: a Strict session starts", startedN?.ok === true && typeof sessionN === "string", {
    ok: startedN?.ok,
    error: startedN?.error,
  });
  if (typeof sessionN !== "string") throw new Error("session N did not start");
  const driveN = await driveToDrifted("session N", STRICT_PREFS.driftThresholdSec * 1_000);
  await waitForDelivery(1, 200_000);
  await waitForDelivery(2, REPEAT_TIMEOUT_MS);
  const thirdN = await waitForDelivery(3, REPEAT_TIMEOUT_MS);
  // The dismissal is queued behind the `confirm` that creates the record (H2), so give it
  // room, then read the record and everything the race should have left behind.
  await sleep(8_000);
  const raceLog = await swEvalRaw(`globalThis.__fbRaceLog ?? []`);
  const recordsN = await interventionsOf(sessionN);
  const levelThreeN = recordsN.find((r) => r.level === 3);
  const pendingAfterRace = await overlayPendingOf();
  const diagAfterRace = await diagOf();
  const driftedN = await driftedPage();
  const overlayOnPageN =
    driftedN === null ? null : await driftedN.evaluate(() => document.querySelector("fb-focus-overlay") !== null);
  summary.steps.sessionN = {
    waitedMs: thirdN.waitedMs,
    raceLog,
    record: levelThreeN ?? null,
    records: recordsN.map((r) => ({ level: r.level, response: r.response, respondedAt: r.respondedAt })),
    overlayPendingAfter: pendingAfterRace,
    overlayOnPage: overlayOnPageN,
    diagCodes: Array.isArray(diagAfterRace) ? diagAfterRace.map((d) => d.code ?? d) : diagAfterRace,
  };
  check(
    "§8.5: the race really happened — call 1 returned a documentId, the harness replaced the document, and call 2 then ran against a document that was gone (and Chrome rejected it by name)",
    raceLog.some((e) => e.call === 1 && typeof e.documentId === "string") &&
      raceLog.some((e) => e.navigated === true) &&
      raceLog.some((e) => e.call === 2),
    raceLog,
  );
  check(
    "§8.5 / T9 / B-017 H2: the intervention whose overlay lost the race is recorded `dismissed` — and the overlay is nowhere, so call 2 landed in call 1's document or in nothing, never in the new one",
    levelThreeN?.response === "dismissed" && overlayOnPageN !== true,
    summary.steps.sessionN,
  );
  check(
    "§8.5: exactly one dismissal is recorded for it — `recordDismissal` refuses a record that already carries a response, so whichever of the two paths arrives second writes nothing",
    recordsN.filter((r) => r.response === "dismissed").length === 1 && typeof levelThreeN?.respondedAt === "number",
    summary.steps.sessionN.records,
  );
  check(
    "§8.5: no stale `overlay.pending` is left behind — the nonce for an overlay that never mounted is forgotten, so nothing can be answered against it later",
    pendingAfterRace === null,
    { pending: pendingAfterRace },
  );
  check(
    "§8.5 / §9: the shell recorded the race with its own code, and the user is told nothing about it because `dismissed` is the outcome they already see",
    Array.isArray(summary.steps.sessionN.diagCodes) &&
      summary.steps.sessionN.diagCodes.some(
        (c) => String(c).startsWith("E_OVERLAY") || String(c) === "E_INJECT_FAILED",
      ),
    summary.steps.sessionN.diagCodes,
  );
  check(
    "§8.10: the record for an overlay that never ran does NOT claim the channel — `deliveredVia` names the notification and not the overlay",
    levelThreeN?.deliveredVia?.includes("overlay") === false,
    { deliveredVia: levelThreeN?.deliveredVia },
  );
  // Put Chrome's own executeScript back before anything else injects.
  await swEvalRaw(
    `(() => { if (globalThis.__fbRealExec !== undefined) chrome.scripting.executeScript = globalThis.__fbRealExec; return true; })()`,
  );
  const stoppedN = await send("session.stop", {});
  await settle();
  check("session N: the session stops cleanly", stoppedN?.ok === true, stoppedN);
  await closeWindow(driveN.win.id);
  await deleteAllBetween("session N → Q");

  // ====================================================================== session Q
  // §8.2 / AC-24: the clamp, which is the ordinary path. The overlay preference is off,
  // which is the default and the condition D-098/D-102 describe.
  //
  // **What Day 17 changed here, and it is not only the wording (D-116).** This session used
  // to measure a rung-3 decision clamping all the way down to **level 1**, because level 2
  // was a hole too and `highestDeliverableLevel` had nowhere else to land. With the sound
  // deliverable it lands on **level 2**: the clamp is now a clamp from 3 to 2 rather than
  // from 3 to the floor, and that is the behaviour ADR-0009's walk-down was written for —
  // "the highest rung at or below the decided one that the set can deliver". The sound
  // preference is therefore written ON explicitly here: this session is about the overlay's
  // absence, and leaving rung 2's availability to whatever a previous session left behind
  // would make the level it clamps to depend on the order of this file.
  await installCreateSpy(4_000); // variance 5: widen the window in which `pending` stands
  await writePrefs(
    {
      ...STRICT_PREFS,
      overlay: { enabled: false, countdownSec: 5, showTaskLabel: false },
      sound: { enabled: true, tone: "chime", volume: 0.5 },
    },
    "session Q, strict, overlay off, sound on",
  );
  // `sw.ts` re-reads `prefs.overlay` from a `chrome.storage.local.onChanged` listener, which
  // is asynchronous, and the notice below is decided from that cached value on the session's
  // very first input. Run 1 wrote the preference and started the session straight away and
  // saw BOTH ladder notices on the panel; this wait removes the harness's own race from the
  // question, so whatever run 2 sees is the product's.
  await sleep(5_000);
  await pinActive();
  const startedQ = await send("session.start", { draft: draftFor("strict") });
  const sessionQ = startedQ?.data?.sessionId;
  check("session Q: a Strict session starts with the overlay switched off", startedQ?.ok === true, {
    ok: startedQ?.ok,
    error: startedQ?.error,
  });
  if (typeof sessionQ !== "string") throw new Error("session Q did not start");
  await settle();
  const snapQ = await snapshotOf();
  const panelQ = await panel();
  summary.steps.clampNotice = { snapshot: snapQ?.notices ?? [], panel: panelQ.notices };
  check(
    "§8.2 / AC-24 / D-102 / D-115: a Strict session whose overlay is switched off is told `overlay_disabled` as soon as the session exists — the highest rung this user has given up — and NOT the sound's sentence, which would be false here because their sound is on",
    (snapQ?.notices ?? []).some((n) => n.code === "overlay_disabled") &&
      panelQ.notices.includes(bank["notice.overlay_disabled"]) &&
      !(snapQ?.notices ?? []).some((n) => n.code === "sound_disabled") &&
      !panelQ.notices.includes(bank["notice.sound_disabled"]),
    summary.steps.clampNotice,
  );
  const driveQ = await driveToDrifted("session Q", STRICT_PREFS.driftThresholdSec * 1_000);
  const pendingQ = [];
  const watcherQ = setInterval(() => {
    void (async () => {
      const s = await activeState().catch(() => null);
      const p = s?.pending;
      if (p !== undefined && !pendingQ.some((x) => x.interventionId === p.interventionId))
        pendingQ.push({ ...p, seenAt: Date.now() });
    })();
  }, 300);
  await waitForDelivery(1, 200_000);
  await waitForDelivery(2, REPEAT_TIMEOUT_MS);
  const thirdQ = await waitForDelivery(3, REPEAT_TIMEOUT_MS);
  await sleep(3_000);
  clearInterval(watcherQ);
  const recordsQ = await interventionsOf(sessionQ);
  const createsQ = (await creates()).filter((e) => String(e.id).startsWith(`fb.alert.${sessionQ}`));
  const snapQEnd = await snapshotOf();
  const panelQEnd = await panel();
  summary.steps.sessionQ = {
    waitedMs: thirdQ.waitedMs,
    policy: thirdQ.value?.policy,
    pendingSeen: pendingQ.map((p) => ({ level: p.level, clampedFrom: p.clampedFrom ?? null })),
    pendingKeys: [...new Set(pendingQ.flatMap((p) => Object.keys(p)))].sort(),
    records: recordsQ.map((r) => ({ level: r.level, deliveredVia: r.deliveredVia })),
    notifications: createsQ.length,
    notices: (snapQEnd?.notices ?? []).map((n) => n.code),
    panelNotices: panelQEnd.notices,
    overlayPending: await overlayPendingOf(),
  };
  // `clampedFrom` is NOT observable from outside the product, and run 1 is how that was
  // established rather than assumed: `ActiveState.pending` (reducer `alertNow`) carries
  // `interventionId`, `episodeId`, `level`, `createdAt`, `tabId` and `host` — and no
  // `clampedFrom`, which travels only on the `DeliverAlert` effect, and effects are not
  // persisted. So the clamp is asserted here by its CONSEQUENCE: a Strict episode's third
  // check-in, which §3's ladder decides at rung 3, is delivered and recorded at the highest
  // rung this set can carry — **level 2 since Day 17**, not level 1 — and carries no overlay.
  //
  // D-107 is the warning this paragraph exists for: an acceptance criterion once described
  // a record the product cannot write. So the levels below are read out of `pending` and
  // out of the records as they really are, and `pendingSeen` is published in the summary
  // whatever it contains.
  check(
    "§8.2 / AC-24 / D-116: the rung-3 check-in of a session that cannot host an overlay CLAMPS — and it clamps to LEVEL 2, the highest rung this set can carry, not to the floor: the three decisions of the episode stand at 1, 2 and 2, with no overlay anywhere",
    thirdQ.value?.policy?.level === 2 &&
      pendingQ.length === 3 &&
      pendingQ.map((p) => p.level).join(",") === "1,2,2" &&
      summary.steps.sessionQ.overlayPending === null,
    summary.steps.sessionQ,
  );
  note(
    "WHAT §8.2 CANNOT ASSERT, named rather than glossed: `clampedFrom` reaches no surface a test can read. " +
      "`ActiveState.pending` does not carry it (src/core/session/reducer.ts, the `pending` literal in `alertNow`), " +
      "`InterventionRecord` has no field for it (DATA_MODEL §2), and the snapshot does not publish it, so a clamp " +
      "from rung 3 and a clamp from rung 2 are indistinguishable in storage. The clamp is asserted above by the " +
      "level that was delivered and the channel that was not. What would settle it is persisting the decision — " +
      "a `clampedFrom` on the record, or a diag code at the clamp — neither of which exists today.",
  );
  check(
    "§8.2 / AC-24: it still delivers — three notifications were really created, three records were written, the cap was spent three times, and no overlay was ever put on a page",
    createsQ.length === 3 &&
      recordsQ.length === 3 &&
      thirdQ.value?.policy?.sessionCount === 3 &&
      summary.steps.sessionQ.overlayPending === null,
    summary.steps.sessionQ,
  );
  check(
    "§8.2 / D-116: every one of those records is honest about what carried it — the level-1 record names the notification and nothing above it, the two level-2 records name the sound as well, and not one of the three claims the overlay",
    recordsQ.length === 3 &&
      recordsQ.every((r) => r.deliveredVia.includes("notification") && !r.deliveredVia.includes("overlay")) &&
      recordsQ.filter((r) => r.level === 1).every((r) => !r.deliveredVia.includes("sound")) &&
      recordsQ.filter((r) => r.level === 2).length === 2 &&
      recordsQ.filter((r) => r.level === 2).every((r) => r.deliveredVia.includes("sound")),
    summary.steps.sessionQ.records,
  );
  check(
    "§8.2 / D-101: ONE ladder sentence for the whole session — the clamp site stays silent while `overlay_disabled` is already standing, so the panel carries that sentence once and never a second one about a channel this user did not turn off",
    (snapQEnd?.notices ?? []).filter((n) => n.code === "overlay_disabled").length === 1 &&
      !(snapQEnd?.notices ?? []).some((n) => n.code === "sound_disabled") &&
      !panelQEnd.notices.includes(bank["notice.sound_disabled"]),
    summary.steps.sessionQ.notices,
  );
  const stoppedQ = await send("session.stop", {});
  await settle();
  check("session Q: the session stops cleanly", stoppedQ?.ok === true, stoppedQ);
  await closeWindow(driveQ.win.id);

  // ---- what this run measured that nobody had asked it to -----------------------------
  if (summary.steps.sessionStartNotice !== undefined && summary.steps.sessionStartNotice.notices.length > 0) {
    finding(
      "D-116 / AUDIO_SPEC §6.5, measured: a STRICT session still raises a ladder notice at session start with " +
        "BOTH channels on — the overlay switched on with the host permission held, and the sound preference on " +
        "in the worker's own `storage.local` (asserted above this session). This run's own session S went on to " +
        "deliver a real level-2 sound and a real level-3 overlay, so nothing in its ladder was missing, and the " +
        `notice it raised at start was ${JSON.stringify(summary.steps.sessionStartNotice.notices.map((n) => n.code))}. ` +
        "The two places to look are the gate and the subtraction: since D-117 the engine's session-start site " +
        "gates on `missingChannels(ladderRungs(mode), channels)` minus `undeterminedChannels()`, so a notice here " +
        "means either a channel was computed as absent rather than undetermined, or the set itself was missing " +
        "one — and `addNotice` is idempotent, so a sentence raised on the session's first input is never " +
        "corrected once the channel turns out to be there seconds later.",
    );
  }
  if ((summary.steps.sessionQ?.notices ?? []).length > 1) {
    finding(
      "D-101, measured: a Strict session with the overlay OFF ended with more than one ladder sentence on the " +
        `panel — ${JSON.stringify(summary.steps.sessionQ.notices)}. D-101 rules that one ladder sentence is spoken ` +
        'per session and that the non-actionable one loses. The guard it was implemented as — "a ladder notice ' +
        'has already been raised this session" — is consulted at the CLAMP site in `DeliverAlert`; the ' +
        "session-start site in the engine's apply loop raises its own notice on every input with no such guard, " +
        "so two different codes can both reach the panel when the cached `prefs.overlay` value changes between " +
        "inputs. This run waited five seconds after writing the preference precisely so the harness's own race " +
        "could not be the cause.",
    );
  }
  finding(
    "Observed in run 1 of this suite, reported and NOT isolated: after `data.deleteAll`, every IndexedDB write " +
      "for the rest of that worker evaluation failed. Two later sessions delivered their check-ins, counted them " +
      "and showed their notifications, and wrote no segments and no InterventionRecords at all, with " +
      "`E_FX_SEGMENT`, `E_FX_INTERVENTION` and `E_CARRY_READ_FAILED` in the diag. A user who deletes their data " +
      "and keeps working would record nothing until the worker is next evaluated. Whether that is the intended " +
      "cost of deleting the database or a defect is not something this file establishes; what it establishes is " +
      "the behaviour, which is why this suite now restarts the worker after a delete-all.",
  );

  // ---- the privacy sweep over everything this day's overlay touched -------------------
  const sweep = await readStores();
  const sweptSession = { ...sweep.sessionArea };
  delete sweptSession[CREATE_LOG_KEY];
  const stored = JSON.stringify({
    local: sweep.local,
    session: sweptSession,
    sessions: sweep.sessions,
    segments: sweep.segments,
    interventions: sweep.interventions,
  });
  const forbidden = [TITLES.relevant, TITLES.irrelevant, TITLES.rig, "/page?t=", "http://", `:${PORT}/`, RIG_NONCE];
  summary.steps.privacy = {
    bytes: stored.length,
    found: forbidden.filter((f) => stored.includes(f)),
    taskLabelInStorage: stored.includes(TASK),
  };
  check(
    "§8.6 / AC-16: nothing the overlay ran against is persisted — no page title, no URL, no path, no port anywhere the product stores, across storage.local, storage.session, SessionRecords, segments and InterventionRecords",
    summary.steps.privacy.found.length === 0 && stored.length > 0,
    summary.steps.privacy,
  );
  check(
    "§8.6: the overlay's own words reached the page and not storage — with showTaskLabel off the task label never entered a page's DOM, and the nonce the rig minted is in no store",
    !stored.includes(RIG_NONCE),
    { nonceStored: stored.includes(RIG_NONCE) },
  );

  // ---- closing ------------------------------------------------------------------------
  skip(
    "the host-permission prompt (OVERLAY_SPEC §7.2)",
    "`permissions.request` needs a real user gesture and shows Chrome's own dialog, which no automated test " +
      "can drive. This run uses a VARIANT BUILD whose manifest grants the same two patterns at install " +
      "(summary.variantBuild), and asserts the grant through `permissions.contains`. The prompt itself, and " +
      "`permissions.onRemoved` flipping the preference back off, stay owner checks.",
  );
  skip(
    "prefers-reduced-motion against the real OS setting (OVERLAY_SPEC §7.4)",
    "The media query can be emulated; the OS setting cannot. The overlay has no appearance transition in " +
      "either setting, so there is nothing to suppress — which is a code fact, not a browser measurement.",
  );
  skip(
    "the <dialog> contention fallback (`dialog.open = true`)",
    `showModal() does not throw on Chrome ${summary.chrome} when the page already has a modal open, so the ` +
      "fallback branch was not reached. See the findings.",
  );
  skip(
    "whether a hostile page can make the overlay unusable by SCRIPT",
    "Page script can remove the host element in two lines. SECURITY T17/T18 accept that as residual and D-095 " +
      "records the decision not to ship a re-insertion loop. Nothing here claims otherwise.",
  );
  // The two skips that stood here on the Day 16 run — "a Strict session with a working
  // overlay is told NOTHING at session start" and "a level-2 delivery" — are gone, because
  // both are real checks in this run: session S measures the first (with session D as its
  // control) and sessions S and Q both measure the second. D-113 said the first would
  // become a real check on Day 17; this is the file where that happened.
  skip(
    "whether the check-in sound can actually be HEARD (AUDIO_SPEC §6, FEASIBILITY M7)",
    "A test cannot hear anything, and §6 is explicit about it: \u201c`ok: true` from the audio API does not prove " +
      "the user heard it\u201d. What this run establishes is the chain up to the speaker — the offscreen document " +
      "created with reason AUDIO_PLAYBACK, the message reaching it, an `AudioContext` that reached `running`, " +
      'and `deliveredVia` naming `"sound"` off the back of that answer (the first three are measured in ' +
      "`tests/e2e/alerts.mjs`, which wraps the two calls; this file measures the record). Whether it is audible, " +
      "and whether it is gentle enough for somebody already overstimulated, is an owner check — as is SD-11's " +
      "re-test of M7 run 1's first-beep miss, which AUDIO_SPEC §6 assigns to this day and which no harness can " +
      "stand in for. Day 16 is the argument for keeping these apart: it shipped an overlay that mounted " +
      "correctly, reported success, and lived eight milliseconds.",
  );

  await page.evaluate(async (k) => chrome.storage.session.remove(k), CREATE_LOG_KEY);
  const leftovers = await page.evaluate(async () => Object.keys(await chrome.storage.session.get(null)));
  check(
    "the harness leaves no key of its own behind in the extension's storage",
    !leftovers.includes(CREATE_LOG_KEY),
    leftovers,
  );
  check("no panel command went unanswered during the run", timedOutCommands.length === 0, timedOutCommands);
  check("the panel page threw nothing during the run", pageErrors.length === 0, pageErrors);
  summary.realIdleState = idleSignal.realStates[0] ?? null;
  check(
    "the ACTIVE_INPUT signal the drift rule needs was supplied for the whole run, on both paths the shell reads it from",
    idleSignal.pins > 0 && idleSignal.failures === 0 && idleSignal.dispatchAvailable === true,
    idleSignal,
  );
} catch (err) {
  fail(`harness: ${err?.stack ?? err?.message ?? err}`);
} finally {
  clearInterval(pinTimer);
  await browser?.close().catch(() => undefined);
  await new Promise((resolve) => server.close(resolve));
  rmSync(profile, { recursive: true, force: true });
  rmSync(variant, { recursive: true, force: true });
}

done();
