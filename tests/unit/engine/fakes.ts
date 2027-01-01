// In-memory effect ports and a storage harness for the engine tests.
import { createFakeClock, type FakeClock } from "../../../src/core/clock";
import { decideAlert } from "../../../src/core/policy";
import { DAY15_CHANNELS } from "../policy/helpers";
import type { UiSnapshot } from "../../../src/core/session/snapshot";
import type { SessionInput } from "../../../src/core/session/types";
import { createEngine, type EngineOptions, type EngineReply, type EngineRepos } from "../../../src/shell/engine/engine";
import type {
  AlarmSpec,
  EffectPorts,
  NotificationContent,
  OverlayShowResult,
  SoundPlayResult,
} from "../../../src/shell/engine/ports";
import { memoryKv, type MemoryKv } from "../../../src/shell/storage/memoryKv";
import { openStorage, type OpenStorageResult } from "../../../src/shell/storage/openStorage";
import { freshFactory, keyRange } from "../storage/fixtures";

export const T0 = 1_800_000_000_000;
export const MIN = 60_000;

export type FakePorts = EffectPorts & {
  log: string[];
  alarms: EffectPorts["alarms"] & { live: Map<string, AlarmSpec> };
  notifications: EffectPorts["notifications"] & {
    live: Map<string, NotificationContent>;
    created: string[];
  };
  action: EffectPorts["action"] & { badge: string; color: string | null; title: string };
  snapshot: EffectPorts["snapshot"] & { published: UiSnapshot[]; stored: unknown };
  /** Makes every port call reject (a "crash" before effects complete). */
  broken: boolean;
};

/**
 * A fake overlay (D-093). `answer` is what the next `show()` returns; `shown` is every
 * request it was given, so a test can assert the overlay was asked for **and** what with.
 */
export type FakeOverlay = {
  show: NonNullable<EffectPorts["overlay"]>["show"];
  shown: { interventionId: string; tabId: number; taskLabel: string }[];
  answer: OverlayShowResult;
};

export function fakeOverlay(answer: OverlayShowResult = { ok: true }): FakeOverlay {
  const o: FakeOverlay = {
    answer,
    shown: [],
    show: (request) => {
      o.shown.push(request);
      return Promise.resolve(o.answer);
    },
  };
  return o;
}

/**
 * A fake sound port (AUDIO_SPEC §4). `answer` is what the next `play()` returns and `plays`
 * counts them, so a test can assert the sound was asked for, how often, and what came back.
 *
 * It takes no argument, which is the contract: a sound is fire-and-forget and there is
 * nothing to identify, cancel or reconcile.
 */
export type FakeSound = {
  play: NonNullable<EffectPorts["sound"]>["play"];
  plays: number;
  answer: SoundPlayResult;
};

export function fakeSound(answer: SoundPlayResult = { ok: true }): FakeSound {
  const s: FakeSound = {
    answer,
    plays: 0,
    play: () => {
      s.plays += 1;
      return Promise.resolve(s.answer);
    },
  };
  return s;
}

export function fakePorts(
  log: string[] = [],
  overlay?: EffectPorts["overlay"],
  sound?: EffectPorts["sound"],
): FakePorts {
  const ports: FakePorts = {
    ...(overlay !== undefined && { overlay }),
    ...(sound !== undefined && { sound }),
    log,
    broken: false,
    alarms: {
      live: new Map(),
      create: (name, spec) => step(`alarm.create:${name}`, () => ports.alarms.live.set(name, spec)),
      clear: (name) => step(`alarm.clear:${name}`, () => ports.alarms.live.delete(name)),
    },
    notifications: {
      live: new Map(),
      created: [],
      create: (id, content) =>
        step(`notify.create:${id}`, () => {
          ports.notifications.created.push(id);
          ports.notifications.live.set(id, content);
        }),
      clear: (id) => step(`notify.clear:${id}`, () => ports.notifications.live.delete(id)),
      exists: (id) =>
        ports.broken ? Promise.reject(new Error("crash")) : Promise.resolve(ports.notifications.live.has(id)),
      listIds: () =>
        ports.broken ? Promise.reject(new Error("crash")) : Promise.resolve([...ports.notifications.live.keys()]),
    },
    action: {
      badge: "",
      color: null,
      title: "",
      setBadgeText: (t) => step(`badge:${t}`, () => (ports.action.badge = t)),
      setBadgeColors: (bg) => step(`badgeColor:${bg}`, () => (ports.action.color = bg)),
      setTitle: (t) => step("title", () => (ports.action.title = t)),
    },
    snapshot: {
      published: [],
      stored: undefined,
      read: () => Promise.resolve(ports.snapshot.stored),
      publish: (s) =>
        step("snapshot", () => {
          ports.snapshot.published.push(s);
          ports.snapshot.stored = s;
        }),
    },
  };
  function step(name: string, run: () => unknown): Promise<void> {
    log.push(name);
    if (ports.broken) return Promise.reject(new Error("crash"));
    run();
    return Promise.resolve();
  }
  return ports;
}

export type Harness = {
  local: MemoryKv;
  factory: IDBFactory;
  clock: FakeClock;
  repos: EngineRepos;
  close: () => void;
  /** The whole openStorage result, for tests that need the full repository set. */
  session: OpenStorageResult;
  /** The cap storage was opened with, when a test shrank it. */
  segmentCap?: number;
};

/** Opens real repositories over memoryKv + fake-indexeddb (as the SW does). */
export async function harness(
  local: MemoryKv = memoryKv(),
  factory: IDBFactory = freshFactory(),
  start = T0,
  /** Invariant 6: a small cap makes the "extend the last row" path testable. */
  segmentCap?: number,
): Promise<Harness> {
  const clock = createFakeClock(start);
  const opened = await openStorage({
    local,
    session: memoryKv(),
    idbFactory: factory,
    now: () => clock.now(),
    idbKeyRange: keyRange,
    ...(segmentCap !== undefined && { segmentCap }),
  });
  return {
    local,
    factory,
    clock,
    repos: opened.repos,
    close: opened.close,
    session: opened,
    ...(segmentCap !== undefined && { segmentCap }),
  };
}

/**
 * The real policy, as the service worker wires it (ALERT_SPEC §2). Tests that want a
 * particular decision pass their own `decideAlert`; the rest get the product's.
 */
export const realPolicy: EngineOptions["decideAlert"] = (state, prefs, now, ctx) => decideAlert(state, prefs, now, ctx);

/**
 * The channels an engine under test can deliver, unless the test says otherwise
 * (ADR-0009). Day 15's set, so every expectation written before Day 16 still describes
 * the engine it was written against; a test about the overlay passes its own set.
 */
export const defaultChannels: EngineOptions["deliverableChannels"] = () => DAY15_CHANNELS;

export function engineFor(h: Harness, ports: FakePorts, over: Partial<EngineOptions> = {}) {
  let n = 0;
  return createEngine({
    decideAlert: realPolicy,
    deliverableChannels: defaultChannels,
    repos: h.repos,
    ports,
    clock: h.clock,
    newId: () => `sess${++n}`,
    // The reducer must hold `segSeq` at the cap the repository actually uses (D-032).
    ...(h.segmentCap !== undefined && { segmentCap: h.segmentCap }),
    ...over,
  });
}

export const startDraft = {
  draft: {
    taskLabel: "Write report",
    objective: "Finish the draft",
    allowedHosts: ["docs.example.com"],
    keywords: ["report"],
    plannedMin: 60,
  },
};

/** The sessionId from a session.start reply (typed, so no base-to-string lint error). */
export function sessionIdOf(reply: EngineReply): string {
  if (!reply.ok) return "";
  const id: unknown = reply.data?.sessionId;
  return typeof id === "string" ? id : "";
}

export const command = (type: string, payload: unknown = {}): SessionInput =>
  ({ kind: "command", command: { type, payload } }) as SessionInput;
