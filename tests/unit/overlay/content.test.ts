// @vitest-environment jsdom
/**
 * The overlay content script (OVERLAY_SPEC §4, §5; API_CONTRACTS §4.6–§4.7).
 *
 * ## What these assertions are worth
 *
 * **Real here:** the structure (a closed shadow root on a top-layer `<dialog>`), that the
 * generic text is what is rendered, that every button is wired from the first frame, that
 * the countdown is a display and not a gate, that one overlay sends exactly one response,
 * that the response envelope carries the nonce, and — the one that matters most — that the
 * nonce is reachable from **nowhere** except the closure: not the host element, not an
 * attribute, not `document`.
 *
 * **Not real here, and not dressed up as real:**
 * - `event.isTrusted` cannot be proved by a unit test, and in jsdom it cannot even be
 *   simulated: `isTrusted` is an own, non-configurable getter on every event, jsdom marks
 *   nothing it dispatches as trusted (`element.click()` included), and neither
 *   `Object.defineProperty` nor a subclass can change that — all three were tried. So the
 *   tests that need a trusted event call the overlay's **own handler directly**, with an
 *   event object the test wrote (see `trustedClick`). That proves the handler does the
 *   right thing when the flag is true; it cannot prove that a page is unable to make the
 *   flag true, which is the half SECURITY T8 actually rests on. OVERLAY_SPEC §8.4 is an
 *   e2e assertion and nothing here substitutes for it.
 * - The rejecting half **is** real: the untrusted tests go through real DOM dispatch, with
 *   events that are genuinely untrusted, and nothing happens.
 * - The top layer. jsdom has `showModal`, but `:modal`, the hit test and a page element's
 *   inability to cover the dialog are Chrome behaviour, measured on Day 05 (ARCHITECTURE
 *   §13 V8) and not re-measurable here.
 * - `prefers-reduced-motion` against the user's real OS setting is an owner check (§7.4).
 *   What is asserted is the design that makes it moot: no appearance transition at all.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
// Imported for its side effect: the overlay exports nothing and defines nothing. It only
// installs the setter at evaluation; nothing is rendered and `chrome` is not touched until
// a config arrives, so importing it before the stubs below is safe.
import "../../../src/content/overlay";
import { overlayLabels } from "../../../src/shell/adapters/overlay";
import { defaultPreferences } from "../../../src/core/storage/defaults";

/** The original function behind a prototype method, named without referencing it. */
function own<T>(target: object, key: string): T {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (descriptor === undefined) throw new Error(`no ${key} to patch`);
  return descriptor.value as T;
}

const sent: unknown[] = [];
const roots: ShadowRoot[] = [];
/** Every listener the overlay registered, so a handler can be called without the DOM. */
const listeners: { target: EventTarget; type: string; handler: EventListener }[] = [];

beforeAll(() => {
  // A closed shadow root is unreachable by design (`host.shadowRoot` is null), which is the
  // property under test. The root is captured at creation instead — test instrumentation,
  // not a hole: page script cannot wrap a prototype in our isolated world.
  // Captured through the descriptor, not by naming the method: it has to be the original
  // function, and reading it back off the prototype after patching would recurse.
  const realAttach = own<(this: Element, init: ShadowRootInit) => ShadowRoot>(Element.prototype, "attachShadow");
  Element.prototype.attachShadow = function patched(this: Element, init: ShadowRootInit): ShadowRoot {
    const root = realAttach.call(this, init);
    roots.push(root);
    return root;
  };
  const realAdd = own<EventTarget["addEventListener"]>(EventTarget.prototype, "addEventListener");
  EventTarget.prototype.addEventListener = function patchedAdd(
    this: EventTarget,
    type: string,
    handler: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    if (typeof handler === "function") listeners.push({ target: this, type, handler });
    realAdd.call(this, type, handler, options);
  };
  Object.defineProperty(globalThis, "chrome", {
    configurable: true,
    value: {
      runtime: {
        sendMessage: (message: unknown) => {
          sent.push(message);
          return Promise.resolve(undefined);
        },
      },
    },
  });
});

const labels = (showTask = false) =>
  overlayLabels(
    { ...defaultPreferences(), overlay: { ...defaultPreferences().overlay, showTaskLabel: showTask } },
    "the budget slides",
  );

type Doc = Document & { fbOverlayConfig?: unknown };

function open(over: Record<string, unknown> = {}): ShadowRoot {
  (document as Doc).fbOverlayConfig = {
    nonce: "nonce-1",
    interventionId: "iv-1",
    countdownSec: 5,
    labels: labels(),
    ...over,
  };
  const root = roots.at(-1);
  if (root === undefined) throw new Error("no shadow root was created");
  return root;
}

const close = (): void => {
  (document as Doc).fbOverlayConfig = null;
};

const dialogOf = (root: ShadowRoot): HTMLDialogElement => {
  const dialog = root.querySelector("dialog");
  if (dialog === null) throw new Error("no dialog");
  return dialog;
};

const buttonIn = (scope: ParentNode, text: string): HTMLButtonElement => {
  const all = [...scope.querySelectorAll("button")];
  const found = all.find((b) => b.textContent === text);
  if (found === undefined) throw new Error(`no button "${text}" (have: ${all.map((b) => b.textContent).join(" | ")})`);
  return found;
};

/** The actions row, so "End session" there is not the one inside the confirm panel. */
const buttonNamed = (root: ShadowRoot, text: string): HTMLButtonElement => {
  const actions = root.querySelector("dialog > .actions");
  if (actions === null) throw new Error("no actions row");
  return buttonIn(actions, text);
};

/** The nth disclosure panel: break, mute, stop confirm, in that order. */
const panel = (root: ShadowRoot, index: number): HTMLElement => {
  const found = root.querySelectorAll(".chooser")[index];
  if (!(found instanceof HTMLElement)) throw new Error(`no chooser ${String(index)}`);
  return found;
};

/**
 * Calls the overlay's own handler with an event the test wrote. See the header: jsdom
 * cannot produce a trusted event by any route, so this is the only way to exercise the
 * accepting branch at all — and it proves the branch, not the browser's guarantee.
 */
function fire(target: EventTarget, type: string): void {
  const found = listeners.filter((l) => l.target === target && l.type === type).at(-1);
  if (found === undefined) throw new Error(`no ${type} listener on that element`);
  const run = found.handler;
  run.call(target, { isTrusted: true, type } as unknown as Event);
}

const trustedClick = (el: HTMLElement): void => {
  fire(el, "click");
};

const trustedCancel = (dialog: HTMLDialogElement): void => {
  fire(dialog, "cancel");
};

beforeEach(() => {
  sent.length = 0;
  roots.length = 0;
  listeners.length = 0;
  vi.useFakeTimers();
});

afterEach(() => {
  close();
  vi.useRealTimers();
  document.documentElement.querySelectorAll("fb-focus-overlay").forEach((el) => el.remove());
});

describe("the channel between the two injection calls", () => {
  it("defines exactly one setter on document, and nothing on the page's DOM", () => {
    const descriptor = Object.getOwnPropertyDescriptor(document, "fbOverlayConfig");
    expect(typeof descriptor?.set).toBe("function");
    // Not enumerable, so a page script that could reach this object would not find it by
    // walking keys. (That it cannot reach the object at all is a per-world fact Chrome
    // provides and the e2e must assert.)
    expect(descriptor?.enumerable).toBe(false);
  });

  it("a config of the wrong shape mounts nothing at all", () => {
    (document as Doc).fbOverlayConfig = { nonce: "n" };
    expect(document.querySelector("fb-focus-overlay")).toBeNull();
    (document as Doc).fbOverlayConfig = { nonce: "n", interventionId: "i", countdownSec: 5, labels: {} };
    expect(document.querySelector("fb-focus-overlay")).toBeNull();
  });
});

describe("what it renders (OVERLAY_SPEC §4)", () => {
  it("is a closed shadow root on a host in the page, with a dialog inside", () => {
    const root = open();
    const host = document.querySelector("fb-focus-overlay");
    expect(host).not.toBeNull();
    // The property under test: nothing can get at the contents through the host.
    expect(host?.shadowRoot).toBeNull();
    expect(root.mode).toBe("closed");
    expect(dialogOf(root)).not.toBeNull();
  });

  it("renders the generic title by default — nothing the page should not already know", () => {
    const root = open();
    expect(root.querySelector("h1")?.textContent).toBe("Back to your session?");
    expect(document.documentElement.outerHTML).not.toContain("budget");
  });

  it("renders the task label only when the preference is on", () => {
    const root = open({ labels: labels(true) });
    expect(root.querySelector("h1")?.textContent).toBe("Back to the budget slides?");
  });

  it("holds the host's own box inline and !important, so page CSS cannot restyle it", () => {
    open();
    const host = document.querySelector("fb-focus-overlay");
    expect(host?.getAttribute("style")).toContain("display: block !important");
    expect(host?.getAttribute("style")).toContain("visibility: visible !important");
  });

  it("offers exactly the action set the spec names", () => {
    const root = open();
    for (const text of ["Back to task", "Continue anyway", "Take a break", "Mute", "End session"]) {
      expect(buttonNamed(root, text)).toBeTruthy();
    }
  });

  it("has no appearance transition, in either motion setting", () => {
    const root = open();
    const css = root.querySelector("style")?.textContent ?? "";
    expect(css).not.toContain("transition");
    expect(css).not.toContain("animation");
  });
});

describe("the countdown is a display, not a gate (AC-05)", () => {
  it("shows the configured seconds and counts them down", () => {
    const root = open({ countdownSec: 7 });
    const count = root.querySelector(".count");
    expect(count?.textContent).toBe("7");
    vi.advanceTimersByTime(3000);
    expect(count?.textContent).toBe("4");
    vi.advanceTimersByTime(4000);
    expect(count?.textContent).toBe("0");
    expect(root.querySelector(".note")?.textContent).toBe("Ready when you are.");
  });

  it("clamps a countdown outside 5–10 rather than refusing to interrupt", () => {
    expect(open({ countdownSec: 1 }).querySelector(".count")?.textContent).toBe("5");
    close();
    expect(open({ countdownSec: 99 }).querySelector(".count")?.textContent).toBe("10");
  });

  it("a button pressed on the FIRST frame works", () => {
    const root = open();
    // No timer has advanced: the countdown has not ticked once.
    trustedClick(buttonNamed(root, "Back to task"));
    expect(sent).toHaveLength(1);
  });
});

describe("the response (API_CONTRACTS §4.7)", () => {
  it("sends the envelope the contract specifies, nonce included", () => {
    const root = open();
    trustedClick(buttonNamed(root, "Continue anyway"));
    expect(sent[0]).toEqual({
      v: 1,
      id: expect.stringMatching(/^[a-f0-9]{32}$/) as unknown,
      type: "overlay.response",
      nonce: "nonce-1",
      payload: { interventionId: "iv-1", response: "continue" },
    });
  });

  it("removes itself from the page when it answers", () => {
    const root = open();
    trustedClick(buttonNamed(root, "Continue anyway"));
    expect(document.querySelector("fb-focus-overlay")).toBeNull();
    // Gone from the page, not merely hidden in it.
    expect(dialogOf(root).isConnected).toBe(false);
  });

  it("answers once: a second click after the first sends nothing", () => {
    const root = open();
    const button = buttonNamed(root, "Back to task");
    trustedClick(button);
    trustedClick(button);
    expect(sent).toHaveLength(1);
  });

  it("Take a break asks how long, and the chip carries the minutes", () => {
    const root = open();
    trustedClick(buttonNamed(root, "Take a break"));
    expect(sent).toHaveLength(0); // the chooser is not itself an answer
    trustedClick(buttonIn(panel(root, 0), "10 minutes"));
    expect(sent).toEqual([
      expect.objectContaining({ payload: { interventionId: "iv-1", response: "break", breakMinutes: 10 } }),
    ]);
  });

  it("Mute offers the contract's durations, rest-of-session included", () => {
    const root = open();
    trustedClick(buttonNamed(root, "Mute"));
    trustedClick(buttonIn(panel(root, 1), "Rest of session"));
    expect(sent).toEqual([
      expect.objectContaining({ payload: { interventionId: "iv-1", response: "mute", muteMinutes: -1 } }),
    ]);
  });

  it("End session is sent only after the overlay's own inline confirm", () => {
    const root = open();
    trustedClick(buttonNamed(root, "End session"));
    expect(sent).toHaveLength(0);
    // The confirm offers the way out first-class, and it changes nothing.
    trustedClick(buttonIn(panel(root, 2), "Keep going"));
    expect(sent).toHaveLength(0);
    trustedClick(buttonNamed(root, "End session"));
    trustedClick(buttonIn(panel(root, 2), "End session"));
    expect(sent).toEqual([expect.objectContaining({ payload: { interventionId: "iv-1", response: "stop" } })]);
  });

  it("Escape dismisses it at once (T13: it can always be escaped)", () => {
    const root = open();
    trustedCancel(dialogOf(root));
    expect(sent).toEqual([expect.objectContaining({ payload: { interventionId: "iv-1", response: "dismissed" } })]);
    expect(document.querySelector("fb-focus-overlay")).toBeNull();
  });

  it("a removal from the service worker closes it and sends nothing", () => {
    open();
    close();
    expect(document.querySelector("fb-focus-overlay")).toBeNull();
    expect(sent).toEqual([]);
  });

  it("a second intervention replaces the first rather than stacking", () => {
    open();
    open({ nonce: "nonce-2", interventionId: "iv-2" });
    expect(document.querySelectorAll("fb-focus-overlay")).toHaveLength(1);
    const root = roots.at(-1);
    if (root === undefined) throw new Error("no root");
    trustedClick(buttonNamed(root, "Back to task"));
    expect(sent).toEqual([expect.objectContaining({ nonce: "nonce-2" })]);
  });
});

describe("the nonce stays in the closure (OVERLAY_SPEC §5)", () => {
  it("is nowhere in the page's DOM, in any attribute, or on document", () => {
    open();
    expect(document.documentElement.outerHTML).not.toContain("nonce-1");
    const host = document.querySelector("fb-focus-overlay");
    expect([...(host?.attributes ?? [])].map((a) => a.value).join(" ")).not.toContain("nonce-1");
    // `nonce` is a real HTMLElement property (the CSP one); what matters is that ours is
    // not in it.
    expect((host as HTMLElement | null)?.nonce).not.toBe("nonce-1");
    // The setter is write-only: reading the channel back gives nothing.
    expect((document as Doc).fbOverlayConfig).toBeUndefined();
  });
});

describe("isTrusted (SECURITY T8) — what a unit test can and cannot say", () => {
  it("a synthetic click with isTrusted false changes nothing", () => {
    const root = open();
    const button = buttonNamed(root, "Back to task");
    const event = new MouseEvent("click", { bubbles: true });
    // jsdom's constructed events are already untrusted; the assertion makes the premise
    // explicit rather than assuming it.
    expect(event.isTrusted).toBe(false);
    button.dispatchEvent(event);
    expect(sent).toEqual([]);
    expect(document.querySelector("fb-focus-overlay")).not.toBeNull();
  });

  it("a synthetic cancel does not dismiss it either", () => {
    const root = open();
    dialogOf(root).dispatchEvent(new Event("cancel", { cancelable: true, composed: true }));
    expect(sent).toEqual([]);
  });
});
