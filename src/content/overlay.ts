/**
 * The Strict overlay (OVERLAY_SPEC v1.0, FR-I6, API_CONTRACTS §4).
 *
 * Injected on demand with `scripting.executeScript({files})` into the **isolated world**,
 * built as a self-contained classic IIFE. This is the only Focus Buddy code that runs
 * inside a page the product does not control, so every rule below is load-bearing:
 *
 * - **It reads nothing from the page.** Not the title, not the URL, not the DOM. Every
 *   string it renders arrives in the config the service worker hands over; the SW already
 *   knows the host from `tabs` metadata (OVERLAY_SPEC §1.4).
 * - **It writes nothing.** No storage, no network, no `eval`, no `Function`.
 * - **The nonce lives in a closure** — not on a global, not in a data attribute, not in
 *   `storage.local`, which a content script can read until `harden()` has run
 *   (ARCHITECTURE §13 V1).
 * - **It acts only on `event.isTrusted`** (SECURITY T8). A page can dispatch a synthetic
 *   click at the host element; it cannot forge that flag. A unit test *cannot* prove this,
 *   because a test can only dispatch synthetic events — which is the thing being rejected.
 *   The assertion that matters is the e2e one.
 * - **It can always be escaped** (T13): Escape dismisses it, and every button is live from
 *   the first frame. The countdown is a display, never a gate.
 *
 * ## How the two injection calls meet
 *
 * API_CONTRACTS §4 injects this file first (call 1, which yields the `documentId`) and then
 * a `func` carrying `{nonce, interventionId, ...}` targeted at that same `documentId`
 * (call 2, so a navigation between the two makes call 2 fail instead of landing in a new
 * document — T9). The two calls share a world but not a scope, so they need a channel.
 *
 * The channel is a **setter defined on `document` in the isolated world**. DOM wrappers are
 * per-world in Chrome, so an expando on `document` set from the isolated world is invisible
 * to page script; a shared-DOM channel (a `CustomEvent`, a data attribute, `postMessage`)
 * would hand the page the nonce. It is a setter and not a plain property so that call 2 is
 * an assignment rather than a call across the scope boundary, which keeps the whole mount
 * path inside this file. `null` means "close now" and is how the SW removes the overlay.
 *
 * That `document` expandos really are per-world is Chrome behaviour, not something these
 * unit tests prove: the e2e must assert that page script cannot see `document.fbOverlayConfig`.
 */
(() => {
  /** Response values the overlay may send (API_CONTRACTS §4.7). */
  type OverlayResponse = "back" | "continue" | "break" | "mute" | "stop" | "dismissed";

  type Choice = { readonly minutes: number; readonly label: string };

  /**
   * Every user-visible string, resolved from the message bank by the shell. The overlay
   * holds no copy of its own: the bank is the single source of truth (ADR-0007), and
   * bundling it in here would put the whole bank inside a page we do not control.
   */
  type Labels = {
    title: string;
    body: string;
    countdown: string;
    countdownDone: string;
    back: string;
    continueAnyway: string;
    takeBreak: string;
    mute: string;
    stop: string;
    breakChooser: string;
    muteChooser: string;
    breakOptions: readonly Choice[];
    muteOptions: readonly Choice[];
    stopConfirm: string;
    stopConfirmAction: string;
    keepGoing: string;
    cancel: string;
  };

  type Config = {
    nonce: string;
    interventionId: string;
    countdownSec: number;
    labels: Labels;
  };

  const isRecord = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);

  const isText = (v: unknown): v is string => typeof v === "string";

  function readChoices(v: unknown): readonly Choice[] | null {
    if (!Array.isArray(v)) return null;
    const out: Choice[] = [];
    for (const item of v) {
      if (!isRecord(item) || typeof item.minutes !== "number" || !isText(item.label)) return null;
      out.push({ minutes: item.minutes, label: item.label });
    }
    return out;
  }

  const LABEL_KEYS = [
    "title",
    "body",
    "countdown",
    "countdownDone",
    "back",
    "continueAnyway",
    "takeBreak",
    "mute",
    "stop",
    "breakChooser",
    "muteChooser",
    "stopConfirm",
    "stopConfirmAction",
    "keepGoing",
    "cancel",
  ] as const;

  /**
   * The config is validated even though it comes from our own service worker. The cost is
   * a few lines; the alternative is a `TypeError` thrown inside somebody else's page.
   */
  function readConfig(value: unknown): Config | null {
    if (!isRecord(value)) return null;
    const { nonce, interventionId, countdownSec, labels } = value;
    if (!isText(nonce) || nonce === "" || !isText(interventionId) || interventionId === "") return null;
    if (typeof countdownSec !== "number" || !Number.isFinite(countdownSec)) return null;
    if (!isRecord(labels)) return null;
    const text: Record<string, string> = {};
    for (const key of LABEL_KEYS) {
      const v = labels[key];
      if (!isText(v)) return null;
      text[key] = v;
    }
    const breakOptions = readChoices(labels.breakOptions);
    const muteOptions = readChoices(labels.muteOptions);
    if (breakOptions === null || muteOptions === null) return null;
    return {
      nonce,
      interventionId,
      // 5–10 (OVERLAY_SPEC §4). Out of range is clamped rather than refused: a bad number
      // is no reason to leave a drifting person un-interrupted.
      countdownSec: Math.min(10, Math.max(5, Math.round(countdownSec))),
      labels: {
        title: text.title ?? "",
        body: text.body ?? "",
        countdown: text.countdown ?? "",
        countdownDone: text.countdownDone ?? "",
        back: text.back ?? "",
        continueAnyway: text.continueAnyway ?? "",
        takeBreak: text.takeBreak ?? "",
        mute: text.mute ?? "",
        stop: text.stop ?? "",
        breakChooser: text.breakChooser ?? "",
        muteChooser: text.muteChooser ?? "",
        breakOptions,
        muteOptions,
        stopConfirm: text.stopConfirm ?? "",
        stopConfirmAction: text.stopConfirmAction ?? "",
        keepGoing: text.keepGoing ?? "",
        cancel: text.cancel ?? "",
      },
    };
  }

  /**
   * An envelope id (`^[A-Za-z0-9_-]{1,64}$`, API_CONTRACTS §1). **Not** `crypto.randomUUID`:
   * that needs a secure context and plain http is in `optional_host_permissions`, so on an
   * insecure page it is undefined. `getRandomValues` is available either way.
   */
  function newId(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    let out = "";
    for (const b of bytes) out += b.toString(16).padStart(2, "0");
    return out;
  }

  /** The styles. Scoped to the closed shadow root; see `hostStyle` for the host itself. */
  const CSS = `
:host { all: initial; }
*, *::before, *::after { box-sizing: border-box; }
dialog {
  all: initial;
  box-sizing: border-box;
  display: block;
  max-width: 32rem;
  width: calc(100vw - 2rem);
  padding: 1.5rem;
  border: 1px solid #99f6e4;
  border-radius: 0.75rem;
  background: #ffffff;
  color: #134e4a;
  font-family: system-ui, sans-serif;
  font-size: 16px;
  line-height: 1.45;
  text-align: start;
  box-shadow: 0 1.5rem 3rem rgba(15, 118, 110, 0.25);
}
dialog::backdrop { background: rgba(19, 78, 74, 0.45); }
h1 { margin: 0 0 0.5rem; font-size: 1.25rem; font-weight: 600; color: inherit; }
p { margin: 0 0 1rem; color: inherit; }
.count-row { display: flex; align-items: baseline; gap: 0.5rem; margin: 0 0 1rem; }
.count {
  min-width: 2rem; text-align: center; font-variant-numeric: tabular-nums;
  font-size: 1.25rem; font-weight: 600; color: #0f766e;
}
.note { font-size: 0.875rem; color: #115e59; margin: 0; }
.actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
button {
  all: initial;
  box-sizing: border-box;
  font-family: system-ui, sans-serif;
  font-size: 0.9375rem;
  line-height: 1.2;
  padding: 0.625rem 0.875rem;
  min-height: 2.75rem;
  border-radius: 0.5rem;
  border: 1px solid #0f766e;
  color: #0f766e;
  background: #ffffff;
  cursor: pointer;
  text-align: center;
}
button.primary { background: #0f766e; color: #ffffff; }
button:focus-visible { outline: 3px solid #0f766e; outline-offset: 2px; }
.chooser { margin: 1rem 0 0; }
.chooser[hidden] { display: none; }
.chooser-label { font-size: 0.875rem; margin: 0 0 0.5rem; }
`;

  /**
   * The host's own box, set **inline and `!important`**. The host lives in the page's light
   * DOM, so page CSS can match it by tag name; an important declaration in a style attribute
   * outranks an important author rule in the cascade, so these cannot be overridden from a
   * stylesheet. They can still be defeated by removing the element — see the residual risks
   * in SECURITY T17/T18.
   */
  function hostStyle(host: HTMLElement): void {
    const fixed: readonly (readonly [string, string])[] = [
      ["display", "block"],
      ["position", "static"],
      ["visibility", "visible"],
      ["opacity", "1"],
      ["pointer-events", "auto"],
      ["content-visibility", "visible"],
      ["contain", "none"],
      ["transform", "none"],
      ["filter", "none"],
      ["clip-path", "none"],
    ];
    for (const [prop, value] of fixed) host.style.setProperty(prop, value, "important");
  }

  let active: { close: (reason: OverlayResponse | null) => void } | null = null;

  function mount(config: Config): void {
    // A second intervention in the same document replaces the first rather than stacking.
    active?.close(null);

    const { nonce, interventionId, labels } = config;
    let settled = false;

    // A custom tag name, written literally because lint requires it: a page stylesheet does
    // not reach it by accident, though a page that wants to can still target it by name.
    const host = document.createElement("fb-focus-overlay");
    hostStyle(host);
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = CSS;
    root.appendChild(style);

    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-labelledby", "fb-title");
    dialog.setAttribute("aria-describedby", "fb-body");
    root.appendChild(dialog);

    const title = document.createElement("h1");
    title.id = "fb-title";
    title.textContent = labels.title;
    dialog.appendChild(title);

    const body = document.createElement("p");
    body.id = "fb-body";
    body.textContent = labels.body;
    dialog.appendChild(body);

    // ---- the countdown: a display, not a gate (OVERLAY_SPEC §4) ----
    const countRow = document.createElement("div");
    countRow.className = "count-row";
    const count = document.createElement("span");
    count.className = "count";
    count.setAttribute("aria-hidden", "true");
    count.textContent = String(config.countdownSec);
    const note = document.createElement("p");
    note.className = "note";
    note.textContent = labels.countdown;
    countRow.append(count, note);
    dialog.appendChild(countRow);

    const actions = document.createElement("div");
    actions.className = "actions";
    dialog.appendChild(actions);

    /**
     * One disclosure panel: the overlay's own chip choosers for break and mute, and the
     * inline confirm for Stop. They are the overlay's own because a content-script click
     * cannot open the side panel (API_CONTRACTS §4.7).
     */
    function panel(labelText: string, cancelLabel: string, chips: readonly HTMLButtonElement[]): HTMLElement {
      const wrap = document.createElement("div");
      wrap.className = "chooser";
      wrap.hidden = true;
      const label = document.createElement("p");
      label.className = "chooser-label";
      label.textContent = labelText;
      wrap.appendChild(label);
      const row = document.createElement("div");
      row.className = "actions";
      for (const chip of chips) row.appendChild(chip);
      row.appendChild(
        button(cancelLabel, false, () => {
          wrap.hidden = true;
        }),
      );
      wrap.appendChild(row);
      dialog.appendChild(wrap);
      return wrap;
    }

    const breakChooser = panel(
      labels.breakChooser,
      labels.cancel,
      labels.breakOptions.map((o) => button(o.label, false, () => send("break", { breakMinutes: o.minutes }))),
    );
    const muteChooser = panel(
      labels.muteChooser,
      labels.cancel,
      labels.muteOptions.map((o) => button(o.label, false, () => send("mute", { muteMinutes: o.minutes }))),
    );
    // "Stop is sent only after the overlay's own inline confirm" (API_CONTRACTS §4.7).
    const stopConfirm = panel(labels.stopConfirm, labels.keepGoing, [
      button(labels.stopConfirmAction, false, () => send("stop", {})),
    ]);

    function only(open: HTMLElement | null): void {
      for (const panel of [breakChooser, muteChooser, stopConfirm]) panel.hidden = panel !== open;
    }

    actions.append(
      button(labels.back, true, () => send("back", {})),
      button(labels.continueAnyway, false, () => send("continue", {})),
      button(labels.takeBreak, false, () => only(breakChooser)),
      button(labels.mute, false, () => only(muteChooser)),
      button(labels.stop, false, () => only(stopConfirm)),
    );

    /**
     * Every button, with the one rule that matters: a click the browser did not generate
     * does nothing at all (SECURITY T8).
     */
    function button(text: string, primary: boolean, run: () => void): HTMLButtonElement {
      const el = document.createElement("button");
      el.type = "button";
      el.textContent = text;
      if (primary) el.className = "primary";
      el.addEventListener("click", (event: MouseEvent) => {
        if (!event.isTrusted) return;
        run();
      });
      return el;
    }

    /** Escape. The `cancel` event's default is to close, which is exactly what is wanted. */
    dialog.addEventListener("cancel", (event: Event) => {
      if (!event.isTrusted) return;
      send("dismissed", {});
    });

    function send(response: OverlayResponse, extra: { breakMinutes?: number; muteMinutes?: number }): void {
      if (settled) return;
      settled = true;
      const envelope = {
        v: 1 as const,
        id: newId(),
        type: "overlay.response",
        nonce,
        payload: { interventionId, response, ...extra },
      };
      teardown();
      // Fire and forget: a reply the user cannot see is not worth keeping the overlay up
      // for, and a rejected `sendMessage` (a worker that has gone) must not throw into
      // somebody else's page.
      void chrome.runtime.sendMessage(envelope).catch(() => undefined);
    }

    function teardown(): void {
      active = null;
      clearInterval(ticker);
      try {
        dialog.close();
      } catch {
        // Already closed: nothing to do.
      }
      host.remove();
    }

    const ticker = setInterval(() => {
      const left = Number(count.textContent) - 1;
      count.textContent = String(Math.max(0, left));
      if (left > 0) return;
      clearInterval(ticker);
      note.textContent = labels.countdownDone;
    }, 1000);

    active = {
      close: (reason) => {
        if (reason === null) {
          settled = true;
          teardown();
          return;
        }
        send(reason, {});
      },
    };

    document.documentElement.appendChild(host);
    try {
      dialog.showModal();
    } catch {
      // No top layer (an already-open modal, a detached document): the dialog is still in
      // the shadow root and still reachable, so the overlay degrades rather than vanishing.
      dialog.open = true;
    }
    // prefers-reduced-motion is respected by having no appearance transition at all
    // (OVERLAY_SPEC §4): there is nothing to suppress, in either setting.
    dialog.querySelector("button")?.focus();
  }

  /**
   * The channel described at the top of this file. Defined once per document: a second
   * injection of this file finds it already there and leaves it alone, so the mount
   * closure of a live overlay is never orphaned.
   */
  const doc: object = document;
  if (!("fbOverlayConfig" in doc)) {
    Object.defineProperty(doc, "fbOverlayConfig", {
      configurable: true,
      enumerable: false,
      set(value: unknown) {
        if (value === null) {
          active?.close(null);
          return;
        }
        const config = readConfig(value);
        if (config !== null) mount(config);
      },
    });
  }
})();
