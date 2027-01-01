/**
 * Fixtures for the intervention-policy tests (ALERT_SPEC §2).
 *
 * Every state a test builds goes through `validateActiveState` — the same stored-data
 * validator the shell runs — so a fixture cannot drift into a record the product could
 * never hold. A policy test that passes on an impossible state proves nothing.
 */
import { expect } from "vitest";
import { defaultPreferences } from "../../../src/core/storage/defaults";
import { validateActiveState } from "../../../src/core/storage/validate";
import type { DeliverableChannels } from "../../../src/core/policy";
import type { ActiveState, DeliveryChannel, Mode, Preferences } from "../../../src/core/types";

/** A fixed instant, far from a day boundary in any time zone the tests care about. */
export const T0 = 1_800_000_000_000;
export const MIN = 60_000;
export const SEC = 1_000;
export const EPISODE = "ep1";

export type StateOver = {
  mode?: Mode;
  sessionState?: ActiveState["session"]["state"];
  ending?: ActiveState["session"]["ending"];
  phase?: ActiveState["drift"]["phase"];
  episodeId?: string | null;
  policy?: Partial<ActiveState["policy"]>;
  pending?: ActiveState["pending"];
  startedAt?: number;
};

/**
 * A DRIFTED, ACTIVE session with an open episode and an empty policy record: the one
 * state in which `decideAlert` is supposed to deliver. Every test starts here and spoils
 * exactly the thing it is about, so a test's wording is its input.
 */
export function state(over: StateOver = {}): ActiveState {
  const startedAt = over.startedAt ?? T0;
  const episodeId = over.episodeId === undefined ? EPISODE : over.episodeId;
  const phase = over.phase ?? "DRIFTED";
  const built: ActiveState = {
    schemaVersion: 1,
    session: {
      id: "sess1",
      state: over.sessionState ?? "ACTIVE",
      startedAt,
      plannedMin: 60,
      extensionsMin: 0,
      pauses: [],
      taskLabel: "Write report",
      objective: "Finish the draft",
      allowedHosts: ["docs.example.com"],
      keywords: ["report"],
      mode: over.mode ?? "gentle",
      ...(over.ending !== undefined && { ending: over.ending }),
    },
    lastSeenAt: startedAt,
    attention: "ACTIVE_INPUT",
    attentionSince: startedAt,
    idleState: "active",
    browserFocused: true,
    awayMs: 0,
    notified: {},
    drift: {
      phase,
      since: startedAt,
      accumulatedMs: 90 * SEC,
      ...(episodeId !== null && { episodeId }),
    },
    policy: {
      level: 0,
      deliveredAt: [],
      sessionCount: 0,
      repeatsByEpisode: {},
      ...over.policy,
    },
    sessionOverrides: [],
    segSeq: 1,
    ...(over.pending !== undefined && { pending: over.pending }),
  };
  const v = validateActiveState(built);
  if (!v.ok) throw new Error(`fixture is not a valid ActiveState: ${v.errors.join(", ")}`);
  return v.value;
}

/** Preferences, from the real defaults so a test only names what it changes. */
export function prefs(over: Partial<Preferences> = {}): Preferences {
  return { ...defaultPreferences(), ...over };
}

/** The id generator, in the reducer's `ctx.newId` shape. */
export function ids(prefix = "iv"): { newId: () => string; count: () => number } {
  let n = 0;
  return { newId: () => `${prefix}${++n}`, count: () => n };
}

export const pending = (over: Partial<NonNullable<ActiveState["pending"]>> = {}): ActiveState["pending"] => ({
  interventionId: "iv0",
  episodeId: EPISODE,
  level: 1,
  createdAt: T0,
  tabId: 7,
  ...over,
});

/**
 * An instant whose **local** time of day is `hh:mm`, whatever time zone the test run is
 * in. The quiet-hours code reads `new Date(now)`, so a test that hard-coded a UTC instant
 * would assert something different on every machine.
 *
 * This inverts the same local-time reading the code under test uses, which makes these
 * tests weaker than the rest of the file: see the note in quiet.test.ts.
 */
export function atLocal(hh: number, mm = 0): number {
  const base = new Date(T0);
  base.setHours(hh, mm, 0, 0);
  const at = base.getTime();
  expect(new Date(at).getHours()).toBe(hh);
  return at;
}

/** A deliverable-channel set, in the shape the shell hands the policy (ADR-0009). */
export const chans = (...cs: readonly DeliveryChannel[]): DeliverableChannels => new Set(cs);

/**
 * The three named sets the tests argue about. They are *named* rather than written out at
 * each call because the point of ADR-0009 is that the middle one is **not** a prefix of
 * the ladder, and a literal `new Set([...])` at a call site does not say so.
 */
/** Day 15: badge, panel and the notification. A prefix of the ladder; level 1 is its top. */
export const DAY15_CHANNELS = chans("badge", "panel", "notification");
/** Day 16: the overlay lands before the sound, so levels 1 and 3 work and level 2 does not. */
export const DAY16_CHANNELS = chans("badge", "panel", "notification", "overlay");
/** Day 17 and after: the whole ladder. */
export const ALL_CHANNELS = chans("badge", "panel", "notification", "sound", "overlay");
/**
 * Day 17 with the overlay switched off — the ordinary Strict build from now on. Levels 1
 * and 2 work and level 3 does not, which is `DAY16_CHANNELS` the other way up, and the
 * second half of what D-117 needed a name for.
 */
export const WITHOUT_OVERLAY = chans("badge", "panel", "notification", "sound");
/** Level 0 only: a shell that cannot even raise a notification. */
export const LEVEL0_CHANNELS = chans("badge", "panel");
