/**
 * Shared pieces of the side panel (PANEL_SPEC §4.6–§4.8, UX_GUIDELINES §4, §7).
 *
 * Every user-visible string comes from the bank through `format()`. Icons are decorative
 * shapes and are hidden from assistive technology; the words carry the meaning (1.4.1).
 */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { format, type MessageKey } from "../../core/messages";
import type { NoticeCode, SnapshotSession, SnapshotStatus } from "../../core/session";
import type { Attention } from "../../core/types";
import { CommandError, send, type PanelCommandType } from "../shared/client";

const STATUS_KEYS: Readonly<Record<SnapshotStatus, MessageKey>> = {
  on_task: "status.on_task",
  unsure: "status.unsure",
  drift_pending: "status.drift_pending",
  drifted: "status.drifted",
  recovering: "status.recovering",
  excluded: "status.excluded",
};

const NOTICE_KEYS: Readonly<Record<NoticeCode, MessageKey>> = {
  notifications_unavailable: "notice.notifications_unavailable",
  alert_channel_unavailable: "notice.alert_channel_unavailable",
  overlay_permission_missing: "notice.overlay_permission_missing",
  overlay_unavailable_page: "notice.overlay_unavailable_page",
  overlay_disabled: "notice.overlay_disabled",
  storage_error: "notice.storage_error",
  prefs_reset: "notice.prefs_reset",
  safe_mode: "notice.safe_mode",
};

const ATTENTION_KEYS: Readonly<Record<Exclude<Attention, "ACTIVE_INPUT">, MessageKey>> = {
  IDLE: "status.idle",
  LOCKED: "status.locked",
  BROWSER_UNFOCUSED: "status.unfocused",
};

/**
 * Shape, not only colour (1.4.1). Decorative: the same meaning is in the words, so these are
 * hidden from assistive technology and never the only carrier of a state.
 *
 * The shapes are the ones UX_GUIDELINES §4 names for each row — speech bubble for a check-in,
 * shield for an excluded site, cup for a break — so the panel, the overlay and the guidelines
 * cannot drift apart. Filled vs hollow circle still separates "on task" from a guess, which is
 * the one distinction a reader has to make at a glance.
 */
const ICONS: Readonly<Record<string, string>> = {
  "status.on_task": "\u25CF",
  "status.unsure": "\u25CB",
  "status.drift_pending": "\u25CB",
  "status.drifted": "\uD83D\uDCAC",
  "status.recovering": "\u21A9",
  "status.excluded": "\uD83D\uDEE1",
  "status.idle": "\u263E",
  "status.locked": "\uD83D\uDD12",
  "status.unfocused": "\uD83E\uDE9F",
  "status.paused": "\u23F8",
  "status.break": "\u2615",
};

/**
 * UX_GUIDELINES §4: only these rows are announced. `unsure` and `drift_pending` are never
 * announced (U2), and neither is a mere change of tab, so a screen-reader user hears a
 * check-in and a return, and never a guess.
 */
const ANNOUNCED: ReadonlySet<MessageKey> = new Set<MessageKey>([
  "status.drifted",
  "status.recovering",
  "status.paused",
  "status.break",
]);

/**
 * The drift phases whose words win over attention (Day 13 ruling, PANEL_SPEC §4.8 as
 * corrected). A check-in **is** waiting in both of these, so "Idle. Nothing is checked until
 * you are back." would be false, and both are announced rows in UX_GUIDELINES §4 — letting
 * attention mask them would withdraw an announcement the user may be part-way through.
 *
 * `drift_pending` deliberately goes the other way: the accumulator is paused while the user
 * is away, so the attention sentence is the true one, and `drift_pending` is announced in
 * neither arrangement.
 */
const DRIFT_WINS: ReadonlySet<SnapshotStatus> = new Set<SnapshotStatus>(["drifted", "recovering"]);

/**
 * The words for a session's status line (§4.8). The session's state comes first, then
 * attention — except over the two drift phases above, where the drift words win, which is
 * the order `statusOf` itself applies inside the snapshot.
 */
export function statusKeyFor(session: SnapshotSession): MessageKey {
  if (session.state === "PAUSED") return "status.paused";
  if (session.state === "ON_BREAK") return "status.break";
  if (session.attention !== "ACTIVE_INPUT" && !DRIFT_WINS.has(session.status)) {
    return ATTENTION_KEYS[session.attention];
  }
  return STATUS_KEYS[session.status];
}

/**
 * §4.8: the visible line is not a live region. A separate visually hidden `role="status"`
 * region carries the text only for an announced status; for every other status it stays
 * empty while the identical words are on screen in the visible line.
 */
export function StatusLine({ statusKey }: { statusKey: MessageKey }) {
  const words = format(statusKey);
  const announced = ANNOUNCED.has(statusKey);
  return (
    <>
      <p className="fb-status">
        <span className="fb-status-icon" aria-hidden="true">
          {ICONS[statusKey] ?? ""}
        </span>
        <span>{words}</span>
      </p>
      <span className="fb-visually-hidden" role="status">
        {announced ? words : ""}
      </span>
    </>
  );
}

/**
 * The engine's notices for this wake (API_CONTRACTS §6), in words from the bank.
 *
 * Until Day 15 nothing rendered them at all, so `notifications_unavailable` — the one
 * that tells a user *why* their check-ins are only appearing here — was published and
 * never shown. D-067's `alert_channel_unavailable` would have been the second. Each
 * code appears at most once in the snapshot (the engine de-duplicates), so each line is
 * shown once; the region is a `role="status"` so one arriving mid-session is announced
 * rather than appearing silently (UX_GUIDELINES §4).
 */
export function Notices({ notices }: { notices: readonly { code: NoticeCode }[] }) {
  if (notices.length === 0) return null;
  return (
    <section className="fb-notices" role="status" aria-label={format("panel.notices")}>
      {notices.map((n) => (
        <p className="fb-notice" key={n.code}>
          {format(NOTICE_KEYS[n.code])}
        </p>
      ))}
    </section>
  );
}

/** AC-16: in words, whenever a session exists. */
export function Monitoring() {
  return <p className="fb-monitoring">{format("panel.monitoring")}</p>;
}

/** §4.7. Never a code, never a stack, never a retry. */
export function CommandFailed() {
  return (
    <p className="fb-failed" role="status">
      {format("panel.commandFailed")}
    </p>
  );
}

/** §7 consistent help: the same two links in the footer of every page type. */
export function Footer() {
  return (
    <footer className="fb-footer">
      <a href="options.html#help" target="_blank" rel="noreferrer">
        {format("label.help")}
      </a>
      <a href="options.html" target="_blank" rel="noreferrer">
        {format("label.openSettings")}
      </a>
    </footer>
  );
}

export function Page({
  heading,
  headingRef,
  children,
}: {
  heading: string;
  /** §4.8 / M1: set when a view needs to put focus back on the heading (see `useHeadingFocus`). */
  headingRef?: React.RefObject<HTMLHeadingElement | null>;
  children?: ReactNode;
}) {
  return (
    <div className="fb-page">
      <main className="fb-main">
        <h1 className="fb-h1" ref={headingRef} tabIndex={headingRef === undefined ? undefined : -1}>
          {heading}
        </h1>
        {children}
      </main>
      <Footer />
    </div>
  );
}

export type RunResult = { ok: true; data: unknown } | { ok: false; code: string };

/**
 * One command per click, and nothing optimistic: the caller re-renders from the next
 * snapshot. `failed` names the control whose command was refused, so §4.7 can sit next to
 * it; it clears on the next snapshot and on the next successful command.
 */
export function useCommand(reset: unknown): {
  failed: string | null;
  clear: () => void;
  run: (control: string, type: PanelCommandType, payload: unknown) => Promise<RunResult>;
} {
  const [failed, setFailed] = useState<string | null>(null);
  const [seen, setSeen] = useState(reset);
  // The documented "adjust state when a prop changes" pattern: a new snapshot clears the
  // failure note without an extra render pass (§4.7).
  if (seen !== reset) {
    setSeen(reset);
    if (failed !== null) setFailed(null);
  }
  return {
    failed,
    clear: () => {
      setFailed(null);
    },
    run: async (control, type, payload) => {
      try {
        const data = await send(type, payload);
        setFailed(null);
        return { ok: true, data };
      } catch (error) {
        setFailed(control);
        return { ok: false, code: error instanceof CommandError ? error.code : "internal" };
      }
    },
  };
}

/**
 * Returns focus to the control that opened a card when the card closes (UX_GUIDELINES §7
 * "Focus"). The opener is unmounted while the card is open, so its ref is only usable
 * again on the render that brings it back.
 */
export function useReturnFocus(open: boolean, opener: React.RefObject<HTMLButtonElement | null>): void {
  const was = useRef(open);
  useEffect(() => {
    if (was.current && !open) opener.current?.focus();
    was.current = open;
  }, [open, opener]);
}

/**
 * Rescues focus a snapshot took with it.
 *
 * A snapshot that changes the view unmounts whatever had focus — the Resume button becomes a
 * Pause button — and the browser drops focus on `<body>`, where the next Tab starts from the
 * top of the document and a screen reader has lost its place (2.4.3, UX_GUIDELINES §7). This
 * puts focus on the view's heading instead, so the reader lands at the top of the *panel*.
 *
 * It fires only when the change actually destroyed focus: if the user is typing in a field
 * that survived, or focus is already inside the new view, nothing moves (3.2.2 — a snapshot
 * arrives on the engine's schedule, not the user's, so it must never steal a caret).
 */
export function useHeadingFocus(snapshot: unknown, heading: React.RefObject<HTMLHeadingElement | null>): void {
  const seen = useRef(snapshot);
  useEffect(() => {
    if (seen.current === snapshot) return;
    seen.current = snapshot;
    const active: Element | null = document.activeElement;
    if (active === null || active === document.body) heading.current?.focus();
  }, [snapshot, heading]);
}

/**
 * U4: one inline confirm, with the safe choice focused. Escape leaves it without acting
 * (2.1.2) and returns focus to the control that opened it.
 */
export function InlineConfirm({
  question,
  safeLabel,
  confirmLabel,
  onCancel,
  onConfirm,
  children,
}: {
  question: string;
  safeLabel: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
  children?: ReactNode;
}) {
  const safe = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    safe.current?.focus();
  }, []);
  return (
    <div
      className="fb-card"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <p className="fb-muted">{question}</p>
      {children}
      <div className="fb-row">
        <button type="button" className="fb-btn fb-btn-primary" ref={safe} onClick={onCancel}>
          {safeLabel}
        </button>
        <button type="button" className="fb-btn" onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}

/**
 * The "More options" disclosure (U3). Escape closes it and returns focus to its button
 * (UX_GUIDELINES §7).
 */
export function Disclosure({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  return (
    <div
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          setOpen(false);
          button.current?.focus();
        }
      }}
    >
      <button
        type="button"
        className="fb-btn"
        ref={button}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setOpen(!open);
        }}
      >
        {label}
      </button>
      <div id={id} hidden={!open}>
        {children}
      </div>
    </div>
  );
}

/**
 * A menu item for a command the router does not implement yet.
 *
 * `aria-disabled`, not `disabled`: the control stays in the tab order, so a keyboard or screen
 * reader user can reach it and hear *why* it does nothing (its reason is its description). A
 * `disabled` button is skipped by Tab and reads as nothing at all, which is how a user ends up
 * hunting for a feature the panel has already explained. The click does nothing but stop.
 */
export function NotYet({ label }: { label: string }) {
  const id = useId();
  return (
    <li>
      <button
        type="button"
        className="fb-btn"
        aria-disabled="true"
        aria-describedby={id}
        onClick={(event) => {
          event.preventDefault();
        }}
      >
        {label}
      </button>
      <span id={id} className="fb-muted">
        {format("panel.notYet")}
      </span>
    </li>
  );
}

/**
 * A chooser of whole minutes: action buttons plus an "Other" field (F7, F9). Choosing acts
 * at once; Escape closes without acting.
 */
export function MinutesChooser({
  legend,
  choices,
  choiceKey,
  actionLabel,
  showOther = false,
  min,
  max,
  note,
  onChoose,
  onCancel,
}: {
  legend: string;
  choices: readonly number[];
  choiceKey: MessageKey;
  /** The label of the button that submits the "Other" field; unused without it. */
  actionLabel?: string;
  showOther?: boolean;
  min?: number;
  max?: number;
  note?: string | undefined;
  onChoose: (minutes: number) => void;
  onCancel: () => void;
}) {
  const [other, setOther] = useState("");
  const first = useRef<HTMLButtonElement>(null);
  const id = useId();
  // The user's own action opened this card, so focus moves into it (UX_GUIDELINES §7).
  useEffect(() => {
    first.current?.focus();
  }, []);
  const lower = min ?? 1;
  const upper = max ?? 60;
  const typed = Number(other);
  const valid = other !== "" && Number.isInteger(typed) && typed >= lower && typed <= upper;
  return (
    <fieldset
      className="fb-fieldset"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <legend>{legend}</legend>
      {note !== undefined && <p className="fb-muted">{note}</p>}
      <div className="fb-row">
        {choices.map((minutes, index) => (
          <button
            type="button"
            className="fb-btn"
            key={minutes}
            ref={index === 0 ? first : undefined}
            onClick={() => {
              onChoose(minutes);
            }}
          >
            {format(choiceKey, { minutes })}
          </button>
        ))}
      </div>
      {showOther && (
        <p className="fb-field">
          <label htmlFor={id} className="fb-label">
            {format("label.otherMinutes", { min: lower, max: upper })}
          </label>
          <input
            id={id}
            type="number"
            min={lower}
            max={upper}
            value={other}
            onChange={(event) => {
              setOther(event.target.value);
            }}
          />
        </p>
      )}
      <div className="fb-row">
        {showOther && (
          <button
            type="button"
            className="fb-btn"
            disabled={!valid}
            onClick={() => {
              onChoose(typed);
            }}
          >
            {actionLabel ?? format("label.startBreak")}
          </button>
        )}
        <button type="button" className="fb-btn" onClick={onCancel}>
          {format("label.cancel")}
        </button>
      </div>
    </fieldset>
  );
}
