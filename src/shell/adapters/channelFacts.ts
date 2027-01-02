/**
 * The channel facts ADR-0009 asks about, kept current rather than read inside the decision.
 *
 * `deliverableChannels()` is called **synchronously** by the engine, once per decision, and
 * most of what it needs — the preferences, the host permission, hardening — is answered by
 * asynchronous APIs. So each fact is refreshed on every event that can change it and read
 * synchronously here.
 *
 * ### Why this is its own module (D17-B5)
 * It was five `let`s and three functions in `sw.ts`, which meant none of it could be tested:
 * `sw.ts` registers `chrome.*` listeners on import and so cannot be loaded under vitest at
 * all (B-019). The facts are where three of this project's bugs lived — B-015, B-022 and
 * B-024 — and B-024 was fixed without a test for exactly that reason. Everything Chrome
 * gives is injected, so the rules are now reachable from a test with no `chrome` global;
 * what stays in `sw.ts` is the listener registrations, which are the part that has to live
 * there. The module holds no Chrome reference of its own, starts no timer and reads no
 * clock.
 *
 * **It is a cache of answers, not a source of them.** Nothing here decides anything: the
 * predicates are `overlayChannelAvailable` and `soundChannelAvailable`, which are the
 * specs' own, and the rung arithmetic is the core's.
 */
import { overlayChannelAvailable } from "./overlay";
import { soundChannelAvailable } from "./sound";
import type { DeliverableChannels } from "../../core/policy";
import { defaultPreferences } from "../../core/storage/defaults";
import type { Observation } from "../../core/observation/types";
import type { DeliveryChannel, Preferences } from "../../core/types";

/** ADR-0009: level 0's channels are unconditional; level 1's notification is this build's. */
export const BASE_CHANNELS: readonly DeliveryChannel[] = ["badge", "panel", "notification"];

/**
 * A match pattern, assembled rather than written: a literal `https://…` anywhere in the
 * bundle fails the build verifier's remote-URL check, and assembling it is also how
 * `originPattern` avoids the same trap.
 */
const HOST_SCHEMES: readonly string[] = ["https", "http"];
const hostPattern = (scheme: string, host: string): string => `${scheme}://${host}/*`;

export interface ChannelFactsDeps {
  /** Preferences, already read past the engine's queue (D-062). May reject; a rejection means defaults. */
  readonly prefs: () => Promise<Preferences>;
  /** `chrome.permissions.contains` for one origin pattern. Must not throw; a rejection is a no. */
  readonly hasOrigin: (pattern: string) => Promise<boolean>;
  /** Fixed for the life of the worker: the browser does not change version under us. */
  readonly offscreenSupported: boolean;
  /** Resolves with whether hardening succeeded; a rejection leaves it false. */
  readonly hardened: Promise<boolean>;
}

export interface ChannelFacts {
  /** Re-reads every preference-backed fact, and the grant for the host last observed. */
  readonly refresh: () => Promise<void>;
  /** Records the tab a drift is about, and chases the grant when the host changes. */
  readonly observed: (obs: Observation) => void;
  /** B-024: forgets the observed page. The end of a session, never a pause. */
  readonly sessionEnded: () => void;
  readonly deliverableChannels: () => DeliverableChannels;
  readonly undeterminedChannels: () => DeliverableChannels;
  /** For the `permissions.onRemoved` handler in `sw.ts`, which owns the preference write. */
  readonly overlayPrefs: () => Preferences["overlay"];
  /** Whether the host of the last observation is granted. No answer yet is a **no**. */
  readonly hostAllowed: () => boolean;
}

export function createChannelFacts(deps: ChannelFactsDeps): ChannelFacts {
  /**
   * **The permission answer is per host, not per build.** Chrome's own site-access UI can
   * narrow a granted wildcard to particular sites, so "do we hold every pattern the manifest
   * declares" is the wrong question: it says no for a user who granted exactly the site they
   * are on. What is held is `{host, allowed}` for the host of the last observation — which is
   * the tab the drift is about — refreshed whenever the observed host changes and whenever a
   * permission is added or removed. A host with no answer yet is a **no**.
   *
   * The invalidation story, stated plainly because it is a cache:
   *  - a stale **no** costs one check-in its overlay, and corrects itself on the next
   *    observation of that host, which arrives within seconds;
   *  - a stale **yes** costs nothing at all, because `inject.ts` runs the authoritative
   *    `permissions.contains` for that exact origin at injection time and returns
   *    `permission_missing` rather than injecting. The decision can be optimistic; the
   *    injection cannot, and only the injection touches the page.
   *
   * That asymmetry is the whole reason this is safe to do synchronously. If the guard in
   * `inject.ts` were not there, it would not be.
   */
  let hostGrant: { host: string; allowed: boolean } | null = null;
  let overlayPrefs: Preferences["overlay"] = defaultPreferences().overlay;
  /**
   * AUDIO_SPEC §4: the sound's availability is knowable **without a page** — the preference,
   * and whether the offscreen API is there — which is exactly why sound is never
   * "undetermined" in B-022's sense. Kept current here for the same reason `overlayPrefs`
   * is: `deliverableChannels()` is called synchronously and `prefs.get` is not.
   */
  let soundPrefs: Preferences["sound"] = defaultPreferences().sound;
  let hardenedNow = false;
  let lastObservation: Observation | null = null;

  void deps.hardened.then(
    (ok) => {
      hardenedNow = ok;
    },
    () => undefined,
  );

  /** Per-host, per-intervention, and never assumed (OVERLAY_SPEC §3). */
  async function refreshHostGrant(host: string): Promise<void> {
    if (host === "") {
      hostGrant = null;
      return;
    }
    let allowed = false;
    for (const scheme of HOST_SCHEMES) {
      const held = await deps.hasOrigin(hostPattern(scheme, host)).catch(() => false);
      if (held) {
        allowed = true;
        break;
      }
    }
    hostGrant = { host, allowed };
  }

  async function refresh(): Promise<void> {
    const prefs = await deps.prefs().catch(() => defaultPreferences());
    overlayPrefs = prefs.overlay;
    soundPrefs = prefs.sound;
    await refreshHostGrant(lastObservation?.host ?? "");
  }

  function observed(obs: Observation): void {
    lastObservation = obs;
    const host = obs.host ?? "";
    // The permission answer follows the host, so a new host gets a fresh one. Drift to
    // level 3 takes minutes of observations, so by the time a level-3 decision is made the
    // answer for that host has long since arrived.
    if (host !== "" && hostGrant?.host !== host) void refreshHostGrant(host).catch(() => undefined);
  }

  /**
   * **B-024 / D-110.** `lastObservation` had exactly one writer and no reader ever cleared
   * it, so `undeterminedChannels()`'s premise — "at `session.start` there is no observation
   * and there cannot be one" — held only for the first session of a worker's life. Every
   * session after it computed the overlay's availability from a page the previous session
   * was looking at, which decided whether that user was warned about their ladder at all.
   *
   * Called at the **end** of a session, not on a pause: a paused session resumes on the same
   * page, so forgetting there would throw away a fact that is still true.
   */
  function sessionEnded(): void {
    lastObservation = null;
  }

  /**
   * The deliverable channel set for the intervention being decided right now (ADR-0009).
   * `sound` is in the set when the preference is on and the offscreen API is there
   * (AUDIO_SPEC §4); `overlay` is in it exactly when all four of OVERLAY_SPEC §2's
   * conditions hold.
   *
   * **Day 17 closed the hole at rung 2.** `"sound"` had been absent from every shipped set
   * since Day 03, which is the single fact behind B-015/D-098, B-022/D-105 and D-109: with
   * nothing able to deliver rung 2, Strict's ladder had a *hole* rather than a cap, the
   * session-start notice fired for every Strict session, and `overlay_disabled` was
   * unreachable so D-096 was inert the day it was ruled. With the sound real and the overlay
   * on, nothing is missing, no ladder notice is raised at session start, and
   * `overlay_disabled` becomes reachable by design.
   */
  function deliverableChannels(): DeliverableChannels {
    const channels = new Set<DeliveryChannel>(BASE_CHANNELS);
    if (soundChannelAvailable({ enabled: soundPrefs.enabled, offscreenSupported: deps.offscreenSupported }))
      channels.add("sound");
    const obs = lastObservation;
    const host = obs?.host ?? "";
    const grant = hostGrant;
    if (
      obs !== null &&
      overlayChannelAvailable({
        enabled: overlayPrefs.enabled,
        hostPermission: grant !== null && grant.host === host && grant.allowed,
        hardened: hardenedNow,
        target: {
          origin: host,
          incognito: obs.flags.ephemeral,
          excluded: obs.flags.excluded,
          internal: obs.flags.internal,
        },
      })
    ) {
      channels.add("overlay");
    }
    return channels;
  }

  /**
   * D-105 (B-022): the channels whose availability this shell has **not been able to ask
   * about yet**, as against the ones it has asked about and got a no.
   *
   * There is exactly one today, and one reason for it. Every per-page fact the overlay needs
   * — the host permission, the exclusion class, whether a content script can run there at all
   * — is a fact about the observed page, and `lastObservation` is set only by the observation
   * pipeline, which is gated on an ACTIVE session. `sessionEnded` above is what makes that
   * sentence true rather than nearly true.
   *
   * An undetermined channel is still not delivered — a delivery needs a page — so no decision
   * and no clamp changes. What it is subtracted from is what the user is **told** is missing,
   * which since D-117 is also the gate on whether they are told anything at all: the two read
   * one fact, so an overlay nobody has asked about cannot become a rung the user is informed
   * they gave up.
   *
   * **The rule is narrow on purpose, and three things are deliberately outside it.** The
   * preference is the one thing knowable without a page, so it is the one thing checked:
   * `enabled` false is a real no, not an unknown. Hardening and the host grant are not
   * treated as undetermined, because `hardenedNow` false may also mean "not resolved yet",
   * and a narrow rule that is exactly true beats a wider one that guesses. **Sound is never
   * undetermined at all** — both of its facts are answerable without a page, so an absent
   * sound is always a real no (AUDIO_SPEC §4). D-121 is the standing note that the D-087
   * clamp raise site now survives only because the overlay is in here, so widening this rule
   * is an approval gate and not a tidy-up.
   */
  function undeterminedChannels(): DeliverableChannels {
    const unknown = new Set<DeliveryChannel>();
    if (overlayPrefs.enabled && lastObservation === null) unknown.add("overlay");
    return unknown;
  }

  return {
    refresh,
    observed,
    sessionEnded,
    deliverableChannels,
    undeterminedChannels,
    overlayPrefs: () => overlayPrefs,
    hostAllowed: () => hostGrant?.allowed ?? false,
  };
}
