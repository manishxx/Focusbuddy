// Shared helpers for the observation-pipeline tests.
import type { ObservationResult, ObserveContext, RawObservation } from "../../../src/core/observation";
import { observe } from "../../../src/core/observation";

export const T0 = 1_800_000_000_000;
export const OWN_ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

export function obsCtx(over: Partial<ObserveContext> = {}): ObserveContext {
  return { incognitoMonitoring: false, userExclusions: [], ownExtensionOrigin: OWN_ORIGIN, ...over };
}

export function raw(over: Partial<RawObservation> = {}): RawObservation {
  return {
    tabId: 7,
    windowId: 1,
    url: "https://docs.example.com/report",
    title: "Quarterly report",
    incognito: false,
    at: T0,
    ...over,
  };
}

export const run = (over: Partial<RawObservation> = {}, ctx: Partial<ObserveContext> = {}): ObservationResult =>
  observe(raw(over), obsCtx(ctx));

/** The observation, or a thrown error naming the drop reason (keeps tests short). */
export function obsOf(over: Partial<RawObservation> = {}, ctx: Partial<ObserveContext> = {}) {
  const r = run(over, ctx);
  if (r.kind === "drop") throw new Error(`dropped: ${r.why}`);
  return r.obs;
}

export const flagsOf = (over: Partial<RawObservation> = {}, ctx: Partial<ObserveContext> = {}) =>
  obsOf(over, ctx).flags;
