/** Fakes and builders for the side-panel tests (PANEL_SPEC §5). */
import { render, type RenderResult } from "@testing-library/react";
import { expect } from "vitest";
import type { SnapshotSession, UiSnapshot } from "../../../src/core/session";
import { App } from "../../../src/ui/sidepanel/App";

export const NOW = Date.UTC(2026, 11, 29, 10, 0, 0);
export const MIN = 60_000;

type Changes = Record<string, { newValue?: unknown; oldValue?: unknown }>;
type Listener = (changes: Changes) => void;

export type FakeChrome = {
  store: Record<string, unknown>;
  sent: { v: number; id: string; type: string; payload: unknown }[];
  listeners: Listener[];
  /** Publishes a new value on `ui.snapshot`, as the service worker would. */
  publish: (value: unknown) => void;
  removed: number;
};

export type ReplyFn = (message: { type: string; payload: unknown; id: string }) => unknown;

/**
 * Installs a `chrome` global with just the surface the panel uses: `storage.session.get`,
 * `storage.session.onChanged` and `runtime.sendMessage`. The panel registers no
 * `runtime.onMessage` listener, so there is none to fake.
 */
export function installChrome(
  options: {
    value?: unknown;
    getRejects?: boolean;
    reply?: ReplyFn;
  } = {},
): FakeChrome {
  const fake: FakeChrome = {
    store: options.value === undefined ? {} : { "ui.snapshot": options.value },
    sent: [],
    listeners: [],
    removed: 0,
    publish: (value) => {
      fake.store["ui.snapshot"] = value;
      for (const l of [...fake.listeners]) l({ "ui.snapshot": { newValue: value } });
    },
  };
  const api = {
    storage: {
      session: {
        get: (key: string) =>
          options.getRejects === true
            ? Promise.reject(new Error("storage"))
            : Promise.resolve(Object.hasOwn(fake.store, key) ? { [key]: fake.store[key] } : {}),
        onChanged: {
          addListener: (l: Listener) => fake.listeners.push(l),
          removeListener: (l: Listener) => {
            fake.removed++;
            fake.listeners = fake.listeners.filter((x) => x !== l);
          },
        },
      },
    },
    runtime: {
      sendMessage: (message: { v: number; id: string; type: string; payload: unknown }) => {
        fake.sent.push(message);
        const data = options.reply?.({ id: message.id, type: message.type, payload: message.payload });
        return Promise.resolve(data ?? { id: message.id, ok: true });
      },
    },
  };
  Object.defineProperty(globalThis, "chrome", { value: api, configurable: true, writable: true });
  return fake;
}

export function uninstallChrome(): void {
  Object.defineProperty(globalThis, "chrome", { value: undefined, configurable: true, writable: true });
}

export const SESSION: SnapshotSession = {
  id: "sess-1",
  state: "ACTIVE",
  awaitingContinue: false,
  taskLabel: "Write the report",
  objective: "Draft the introduction",
  plannedMin: 60,
  endsAt: NOW + 30 * MIN,
  mode: "gentle",
  attention: "ACTIVE_INPUT",
  status: "on_task",
};

export function snapshot(session: Partial<SnapshotSession> | null, extra: Partial<UiSnapshot> = {}): UiSnapshot {
  return {
    v: 1,
    at: NOW,
    session: session === null ? null : { ...SESSION, ...session },
    notices: [],
    ...extra,
  };
}

export function renderPanel(): RenderResult {
  return render(<App />);
}

/** The one heading every view has (§3: from the bank, never the product name). */
export function heading(result: RenderResult): string {
  const h1 = result.container.querySelector("h1");
  expect(h1).not.toBeNull();
  return h1?.textContent ?? "";
}
