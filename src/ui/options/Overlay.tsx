/**
 * The full-page-reminder settings (OVERLAY_SPEC §3, FR-I6, FR-H1).
 *
 * `chrome.permissions.request` needs a user gesture, and a service worker does not have
 * one, so the request is made **here**, inside the click handler, on the page the user is
 * looking at. Nothing is awaited before it: an `await` before the call spends the gesture
 * and Chrome refuses the request.
 *
 * The preference and the permission are **two facts**. Turning the toggle on without
 * granting leaves `prefs.overlay.enabled` false — storing an intention the product cannot
 * act on is the fault D-078 was raised for, and the user would be promised an interruption
 * that could never arrive. The service worker's `permissions.onRemoved` listener clears the
 * preference the other way round, so a permission revoked in Chrome's own UI does not leave
 * a toggle on that no longer does anything.
 */
import { useCallback, useEffect, useState } from "react";
import { format } from "../../core/messages";
import { send } from "../shared/client";
import type { Preferences } from "../../core/types";

/** The countdown range (OVERLAY_SPEC §4): 5–10 seconds, 5 by default. */
const COUNTDOWN_SECONDS: readonly Preferences["overlay"]["countdownSec"][] = [5, 6, 7, 8, 9, 10];

type OverlayPrefs = Preferences["overlay"];

/**
 * The host patterns, read from the manifest rather than written here. Two reasons, both
 * load-bearing: a URL literal in the bundle fails the build verifier, and a pattern that
 * drifted from the manifest would be a request Chrome rejects.
 */
function declaredOrigins(): string[] {
  const declared: unknown = chrome.runtime.getManifest().optional_host_permissions;
  return Array.isArray(declared) ? declared.filter((o): o is string => typeof o === "string") : [];
}

type Notice = "none" | "on" | "denied" | "removed" | "failed";

/** Reads `prefs.overlay` out of a `prefs.get` reply without trusting its shape. */
export function readOverlayPrefs(data: unknown): OverlayPrefs | null {
  if (typeof data !== "object" || data === null || !("prefs" in data)) return null;
  const value: unknown = data.prefs;
  if (typeof value !== "object" || value === null || !("overlay" in value)) return null;
  const overlay: unknown = value.overlay;
  if (typeof overlay !== "object" || overlay === null) return null;
  if (!("enabled" in overlay) || !("countdownSec" in overlay) || !("showTaskLabel" in overlay)) return null;
  const { enabled, countdownSec, showTaskLabel } = overlay;
  if (typeof enabled !== "boolean" || typeof showTaskLabel !== "boolean") return null;
  return { enabled, countdownSec: COUNTDOWN_SECONDS.find((s) => s === countdownSec) ?? 5, showTaskLabel };
}

export function OverlaySettings() {
  const [prefs, setPrefs] = useState<OverlayPrefs | null>(null);
  const [notice, setNotice] = useState<Notice>("none");

  /**
   * The first read. setState happens in the reply callback and never in the effect body:
   * the effect subscribes to an external system (the service worker) and applies what comes
   * back, which is the shape `react-hooks/set-state-in-effect` asks for.
   */
  useEffect(() => {
    let live = true;
    const apply = (value: unknown): void => {
      const read = readOverlayPrefs(value);
      if (live && read !== null) setPrefs(read);
    };
    send("prefs.get", {}).then(apply, () => undefined);
    return () => {
      live = false;
    };
  }, []);

  const load = useCallback(async (): Promise<void> => {
    const read = readOverlayPrefs(await send("prefs.get", {}));
    if (read !== null) setPrefs(read);
  }, []);

  /** One patch, then re-read: the engine is the single writer, so nothing is assumed. */
  const update = useCallback(
    async (patch: OverlayPrefs): Promise<boolean> => {
      try {
        await send("prefs.update", { patch: { overlay: patch } });
        await load();
        return true;
      } catch {
        setNotice("failed");
        return false;
      }
    },
    [load],
  );

  if (prefs === null) return null;
  const current = prefs;

  /**
   * The gesture. `chrome.permissions.request` is the **first** statement, and the
   * preference is written only once Chrome has answered yes.
   */
  function toggleEnabled(): void {
    if (current.enabled) {
      setNotice("none");
      void update({ ...current, enabled: false });
      return;
    }
    const origins = declaredOrigins();
    if (origins.length === 0) {
      setNotice("failed");
      return;
    }
    void chrome.permissions.request({ origins }).then(
      async (granted) => {
        if (!granted) {
          // The toggle stays off, and the page says why.
          setNotice("denied");
          await load();
          return;
        }
        if (await update({ ...current, enabled: true })) setNotice("on");
      },
      () => setNotice("failed"),
    );
  }

  /** Giving the permission back is also a gesture, and also goes first. */
  function revoke(): void {
    const origins = declaredOrigins();
    if (origins.length === 0) return;
    void chrome.permissions.remove({ origins }).then(
      async (removed) => {
        if (!removed) {
          setNotice("failed");
          return;
        }
        // The service worker's own `permissions.onRemoved` listener clears the preference;
        // this write makes the page's own view honest without waiting to be told.
        await update({ ...current, enabled: false });
        setNotice("removed");
      },
      () => setNotice("failed"),
    );
  }

  return (
    <section className="fb-card">
      <h2 className="fb-h1">{format("settings.overlay")}</h2>
      <p className="fb-muted">{format("settings.overlayHelp")}</p>
      <div className="fb-field">
        <label className="fb-label" htmlFor="fb-overlay-enabled">
          <input id="fb-overlay-enabled" type="checkbox" checked={current.enabled} onChange={toggleEnabled} />
          {format("settings.overlayEnable")}
        </label>
      </div>
      <div className="fb-field">
        <label className="fb-label" htmlFor="fb-overlay-countdown">
          {format("settings.overlayCountdown")}
        </label>
        <select
          id="fb-overlay-countdown"
          className="fb-value"
          value={current.countdownSec}
          disabled={!current.enabled}
          onChange={(event) => {
            const seconds = COUNTDOWN_SECONDS.find((s) => String(s) === event.target.value);
            if (seconds !== undefined) void update({ ...current, countdownSec: seconds });
          }}
        >
          {COUNTDOWN_SECONDS.map((seconds) => (
            <option key={seconds} value={seconds}>
              {format("label.seconds", { count: seconds })}
            </option>
          ))}
        </select>
      </div>
      <div className="fb-field">
        <label className="fb-label" htmlFor="fb-overlay-task">
          <input
            id="fb-overlay-task"
            type="checkbox"
            checked={current.showTaskLabel}
            disabled={!current.enabled}
            onChange={() => void update({ ...current, showTaskLabel: !current.showTaskLabel })}
          />
          {format("settings.overlayShowTask")}
        </label>
        <p className="fb-muted">{format("settings.overlayShowTaskHelp")}</p>
      </div>
      {current.enabled ? (
        <button type="button" className="fb-btn" onClick={revoke}>
          {format("settings.revokeSiteAccess")}
        </button>
      ) : null}
      {notice === "on" ? <p className="fb-monitoring">{format("settings.overlayOn")}</p> : null}
      {notice === "denied" ? <p className="fb-warning">{format("settings.overlayDenied")}</p> : null}
      {notice === "removed" ? <p className="fb-monitoring">{format("settings.siteAccessRemoved")}</p> : null}
      {notice === "failed" ? <p className="fb-failed">{format("panel.commandFailed")}</p> : null}
    </section>
  );
}
