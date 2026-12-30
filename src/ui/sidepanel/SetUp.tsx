/**
 * F2: the empty state (step 1) and the confirm form (step 2), PANEL_SPEC §4.1.
 *
 * Nothing is inferred silently (FR-T2): only parser output is pre-filled, every warning is
 * shown next to the field it concerns, and Back keeps the typed text (3.3.7).
 */
import { useEffect, useId, useRef, useState } from "react";
import { format } from "../../core/messages";
import {
  WARNING_CODES,
  WARNING_FIELDS,
  WARNING_MESSAGE_KEYS,
  type ParseWarning,
  type WarningField,
} from "../../core/parser";
import type { Notice, SessionDraft } from "../../core/session";
import { isPlainObject } from "../../core/storage/validate";
import type { Mode } from "../../core/types";
import { CommandFailed, Disclosure, InlineConfirm, Notices, Page, useCommand } from "./parts";
import { userText } from "../shared/text";

const MODES: readonly Mode[] = ["gentle", "adaptive", "strict"];

const MODE_KEYS = [
  ["gentle", "label.modeGentle"],
  ["adaptive", "label.modeAdaptive"],
  ["strict", "label.modeStrict"],
] as const;

const LENGTH_CHOICES = [30, 60, 90] as const;

type ParsedReply = { draft: SessionDraft; warnings: ParseWarning[] };

/** The draft's fields that the form holds as themselves; the length is held as text (m4). */
type Fields = Omit<SessionDraft, "plannedMin">;

const isTextList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** The reply comes from the service worker, but the panel still checks its shape. */
export function parseDraftReply(data: unknown): ParsedReply | null {
  if (!isPlainObject(data) || !isPlainObject(data.draft) || !Array.isArray(data.warnings)) return null;
  const d = data.draft;
  if (typeof d.taskLabel !== "string" || typeof d.objective !== "string") return null;
  if (typeof d.plannedMin !== "number" || !Number.isFinite(d.plannedMin)) return null;
  if (!isTextList(d.allowedHosts) || !isTextList(d.keywords)) return null;
  if (d.nextStep !== undefined && typeof d.nextStep !== "string") return null;
  const mode = MODES.find((m) => m === d.mode);
  if (d.mode !== undefined && mode === undefined) return null;
  const warnings: ParseWarning[] = [];
  for (const w of data.warnings) {
    if (!isPlainObject(w)) return null;
    // The field comes from the code, not from the reply: it is the parser's own mapping.
    const code = WARNING_CODES.find((c) => c === w.code);
    if (code === undefined) return null;
    warnings.push({ code, field: WARNING_FIELDS[code] });
  }
  return {
    draft: {
      taskLabel: d.taskLabel,
      objective: d.objective,
      allowedHosts: d.allowedHosts,
      keywords: d.keywords,
      plannedMin: d.plannedMin,
      ...(d.nextStep !== undefined && { nextStep: d.nextStep }),
      ...(mode !== undefined && { mode }),
    },
    warnings,
  };
}

const FIELDS: readonly WarningField[] = ["plannedMin", "allowedHosts", "objective", "taskLabel", "keywords"];

/** A warning the form has no field for still renders, above the controls (§4.1). */
function Warning({ warning, id }: { warning: ParseWarning; id: string }) {
  return (
    <p className="fb-warning" id={id}>
      {format(WARNING_MESSAGE_KEYS[warning.code])}
    </p>
  );
}

/**
 * `notices` is rendered on every surface here as well as on the session views. With no
 * session there is no status row and no session card, so this is the **only** place a
 * user can be told that storage is in safe mode or that something could not be saved —
 * and those are precisely the notices that explain why starting a session may not work
 * (D-067's lesson applied to the other half of the panel).
 */
export function SetUp({
  activeTaskLabel,
  notices = [],
}: {
  activeTaskLabel: string | undefined;
  notices?: readonly Notice[];
}) {
  const [text, setText] = useState("");
  const [reply, setReply] = useState<ParsedReply | null>(null);
  const [conflict, setConflict] = useState(false);
  // AC-29 / C1: the previous session was ended and this one was then refused. Neither §4.7
  // ("nothing changed") nor silence is true, so the form says what actually happened.
  const [interrupted, setInterrupted] = useState(false);
  const { failed, run, clear } = useCommand(null);
  const fieldId = useId();
  const exampleId = `${fieldId}-example`;
  const field = useRef<HTMLTextAreaElement>(null);
  /*
   * Leaving the confirm form unmounts the button that was pressed, which would drop focus on
   * `<body>` and make the next Tab start at the top of the document (UX_GUIDELINES §7). Step 1
   * is one field, and it still holds what the user typed (3.3.7), so that is where they are put
   * back — not on the heading, which would make them tab past it to carry on.
   */
  const wasForm = useRef(reply !== null);
  useEffect(() => {
    if (wasForm.current && reply === null) field.current?.focus();
    wasForm.current = reply !== null;
  }, [reply]);

  if (reply === null) {
    return (
      <Page heading={format("panel.empty.title")}>
        <Notices notices={notices} />
        <p className="fb-field">
          <label className="fb-label" htmlFor={fieldId}>
            {format("panel.empty.label")}
          </label>
          <textarea
            id={fieldId}
            ref={field}
            aria-describedby={exampleId}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </p>
        <p className="fb-muted" id={exampleId}>
          {format("panel.empty.example")}
        </p>
        {failed === "setUp" && <CommandFailed />}
        <button
          type="button"
          className="fb-btn fb-btn-primary"
          onClick={() => {
            void run("setUp", "parse.intent", { text }).then((result) => {
              if (result.ok) {
                const parsed = parseDraftReply(result.data);
                if (parsed === null) return;
                setReply(parsed);
              }
            });
          }}
        >
          {format("label.setUp")}
        </button>
      </Page>
    );
  }

  return (
    <ConfirmForm
      reply={reply}
      conflict={conflict}
      interrupted={interrupted}
      activeTaskLabel={activeTaskLabel}
      notices={notices}
      failed={failed}
      onStarting={() => {
        clear();
        setInterrupted(false);
      }}
      onBack={() => {
        setReply(null);
        setConflict(false);
        setInterrupted(false);
        clear();
      }}
      onConflict={() => {
        // A refusal the panel has a card for is not a failure note (§4.7).
        clear();
        setConflict(true);
      }}
      onReplaced={(ok) => {
        // Either way the card is finished: it asked one question and got its answer. On
        // success the next snapshot carries the new session and this whole view goes away.
        setConflict(false);
        if (!ok) {
          clear();
          setInterrupted(true);
        }
      }}
      run={run}
    />
  );
}

function ConfirmForm({
  reply,
  conflict,
  interrupted,
  activeTaskLabel,
  notices,
  failed,
  onStarting,
  onBack,
  onConflict,
  onReplaced,
  run,
}: {
  reply: ParsedReply;
  conflict: boolean;
  interrupted: boolean;
  activeTaskLabel: string | undefined;
  notices: readonly Notice[];
  failed: string | null;
  onStarting: () => void;
  onBack: () => void;
  onConflict: () => void;
  onReplaced: (ok: boolean) => void;
  run: ReturnType<typeof useCommand>["run"];
}) {
  const [draft, setDraft] = useState<Fields>({ ...reply.draft, nextStep: "" });
  const [site, setSite] = useState("");
  // The keywords field keeps its own text, so a comma can be typed before the word after it.
  const [keywordText, setKeywordText] = useState(reply.draft.keywords.join(", "));
  /*
   * The length field keeps the raw string too, and is coerced once, on submit. Holding a
   * `number` instead made the field unusable: clearing it ran `Number("")`, which is 0, so the
   * engine's own 5–480 check (§4.7) would have refused a length the user was half-way through
   * typing — and 0 is not what they typed. 3.3.1 wants the message to come from the field that
   * is wrong, not from a value the form invented.
   */
  const [lengthText, setLengthText] = useState(String(reply.draft.plannedMin));
  const typedMin = Number(lengthText);
  const plannedMin = lengthText.trim() !== "" && Number.isInteger(typedMin) ? typedMin : reply.draft.plannedMin;
  const ids = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const wasInterrupted = useRef(interrupted);
  /*
   * The conflict card unmounts with the user's finger still on the button that dismissed it, so
   * focus would land on `<body>`. It goes to the form's heading instead: the notice below it is
   * a live region and is read either way, and from the heading the whole form — the draft they
   * are about to press Start on again — is in front of them (M1's rule, same reasoning).
   */
  useEffect(() => {
    if (!wasInterrupted.current && interrupted) heading.current?.focus();
    wasInterrupted.current = interrupted;
  }, [interrupted]);
  const warnFor = (field: WarningField): ParseWarning | undefined => reply.warnings.find((w) => w.field === field);
  const orphans = reply.warnings.filter((w) => !FIELDS.includes(w.field));
  const described = (field: WarningField): string | undefined =>
    warnFor(field) === undefined ? undefined : `${ids}-${field}`;

  const set = (patch: Partial<Fields>): void => {
    setDraft({ ...draft, ...patch });
  };

  /** The draft as the engine will receive it: the fields, plus the coerced length. */
  const payload = (): SessionDraft => {
    const next = draft.nextStep ?? "";
    return {
      taskLabel: draft.taskLabel,
      objective: draft.objective,
      allowedHosts: draft.allowedHosts,
      keywords: draft.keywords,
      plannedMin,
      ...(next !== "" && { nextStep: next }),
      ...(draft.mode !== undefined && { mode: draft.mode }),
    };
  };

  if (conflict) {
    /*
     * AC-29. The start was not a failure, it was correctly refused, so §4.7 has no place in the
     * question itself: the user's session is alive and well. When the running session's label is
     * not obtainable — the ordinary case, because the panel only reaches the empty state while
     * its snapshot says there is no session — the generic sibling says the same thing without
     * naming a task.
     *
     * This is the view's one confirm (U4), so it is the shared `InlineConfirm`: the safe choice
     * is primary and focused, and Escape leaves it having acted on nothing.
     *
     * "End it and start this one" is two commands, because the router has no replace. The stop
     * is therefore the step that can leave the user somewhere neither card describes: if the
     * start is then refused, the earlier session is gone and this one never began. The panel
     * says so (`panel.previousEnded`) and hands the draft back, intact, for one more press —
     * it does not claim nothing changed, and it does not pretend the setup was lost.
     */
    return (
      <Page heading={format("confirm.title")}>
        <Notices notices={notices} />
        <InlineConfirm
          question={
            activeTaskLabel === undefined
              ? format("session.alreadyActive.generic")
              : format("session.alreadyActive", { task: userText("task", activeTaskLabel) })
          }
          safeLabel={format("session.keepCurrent")}
          confirmLabel={format("session.replace")}
          onCancel={onBack}
          onConfirm={() => {
            void run("replace", "session.stop", {}).then((stopped) => {
              // A refused stop changed nothing at all: §4.7 below the question, card still up.
              if (!stopped.ok) return;
              void run("start", "session.start", { draft: payload() }).then((started) => {
                onReplaced(started.ok);
              });
            });
          }}
        >
          {failed === "replace" && <CommandFailed />}
        </InlineConfirm>
      </Page>
    );
  }

  return (
    <Page heading={format("confirm.title")} headingRef={heading}>
      <Notices notices={notices} />
      <p className="fb-muted">{format("confirm.help")}</p>
      {orphans.map((w) => (
        <Warning key={w.code} warning={w} id={`${ids}-orphan-${w.code}`} />
      ))}

      <p className="fb-field">
        <label className="fb-label" htmlFor={`${ids}-task`}>
          {format("label.task")}
        </label>
        <input
          id={`${ids}-task`}
          type="text"
          value={draft.taskLabel}
          aria-describedby={described("taskLabel")}
          onChange={(event) => {
            set({ taskLabel: event.target.value });
          }}
        />
      </p>
      {warnFor("taskLabel") && <Warning warning={warnFor("taskLabel")!} id={`${ids}-taskLabel`} />}

      <p className="fb-field">
        <label className="fb-label" htmlFor={`${ids}-goal`}>
          {format("label.goal")}
        </label>
        <input
          id={`${ids}-goal`}
          type="text"
          value={draft.objective}
          aria-describedby={described("objective")}
          onChange={(event) => {
            set({ objective: event.target.value });
          }}
        />
      </p>
      {warnFor("objective") && <Warning warning={warnFor("objective")!} id={`${ids}-objective`} />}

      <fieldset className="fb-fieldset">
        <legend>{format("label.length")}</legend>
        <p className="fb-field">
          <label className="fb-label" htmlFor={`${ids}-len`}>
            {format("label.length")}
          </label>
          <input
            id={`${ids}-len`}
            type="number"
            min={5}
            max={480}
            value={lengthText}
            aria-describedby={described("plannedMin")}
            onChange={(event) => {
              setLengthText(event.target.value);
            }}
          />
        </p>
        <div className="fb-row">
          {LENGTH_CHOICES.map((minutes) => (
            <label className="fb-chip-label" key={minutes}>
              <input
                type="radio"
                name={`${ids}-chip`}
                checked={plannedMin === minutes}
                onChange={() => {
                  setLengthText(String(minutes));
                }}
              />
              {format("label.minutes", { minutes })}
            </label>
          ))}
        </div>
      </fieldset>
      {warnFor("plannedMin") && <Warning warning={warnFor("plannedMin")!} id={`${ids}-plannedMin`} />}

      <div className="fb-field">
        <span className="fb-label" id={`${ids}-sites`}>
          {format("label.sites")}
        </span>
        <ul className="fb-chips" aria-labelledby={`${ids}-sites`}>
          {draft.allowedHosts.map((host) => (
            <li key={host}>
              <span className="fb-chip-label">
                {userText("host", host)}
                {/*
                  The host is in the button's name, not in an `aria-label`: 2.5.3 (Label in Name)
                  is about the *visible* words being part of the name, and an aria-label that
                  repeats them is one edit away from no longer matching. Built from the content,
                  the two cannot disagree — "Remove" is what is on screen, "Remove docs.google.com"
                  is what is announced.
                */}
                <button
                  type="button"
                  className="fb-btn"
                  onClick={() => {
                    set({ allowedHosts: draft.allowedHosts.filter((h) => h !== host) });
                  }}
                >
                  {format("label.remove")} <span className="fb-visually-hidden">{userText("host", host)}</span>
                </button>
              </span>
            </li>
          ))}
        </ul>
        <label className="fb-label" htmlFor={`${ids}-site`}>
          {format("label.addSite")}
        </label>
        <input
          id={`${ids}-site`}
          type="text"
          value={site}
          aria-describedby={described("allowedHosts")}
          onChange={(event) => {
            setSite(event.target.value);
          }}
        />
        <button
          type="button"
          className="fb-btn"
          onClick={() => {
            const host = site.trim().toLowerCase();
            if (host === "" || draft.allowedHosts.includes(host)) return;
            set({ allowedHosts: [...draft.allowedHosts, host] });
            setSite("");
          }}
        >
          {format("label.add")}
        </button>
      </div>
      {warnFor("allowedHosts") && <Warning warning={warnFor("allowedHosts")!} id={`${ids}-allowedHosts`} />}

      <Disclosure label={format("label.moreDetails")}>
        <p className="fb-field">
          <label className="fb-label" htmlFor={`${ids}-kw`}>
            {format("label.keywords")}
          </label>
          <input
            id={`${ids}-kw`}
            type="text"
            value={keywordText}
            aria-describedby={described("keywords")}
            onChange={(event) => {
              setKeywordText(event.target.value);
              set({
                keywords: event.target.value
                  .split(",")
                  .map((k) => k.trim())
                  .filter((k) => k !== ""),
              });
            }}
          />
        </p>
        {warnFor("keywords") && <Warning warning={warnFor("keywords")!} id={`${ids}-keywords`} />}
        <fieldset className="fb-fieldset">
          <legend>{format("label.checkInStyle")}</legend>
          {MODE_KEYS.map(([mode, key]) => (
            <label className="fb-chip-label" key={mode}>
              <input
                type="radio"
                name={`${ids}-mode`}
                checked={(draft.mode ?? "gentle") === mode}
                onChange={() => {
                  set({ mode });
                }}
              />
              {format(key)}
            </label>
          ))}
        </fieldset>
        <p className="fb-field">
          <label className="fb-label" htmlFor={`${ids}-next`}>
            {format("label.nextStep")}
          </label>
          <input
            id={`${ids}-next`}
            type="text"
            value={draft.nextStep ?? ""}
            aria-describedby={`${ids}-next-hint`}
            onChange={(event) => {
              set({ nextStep: event.target.value });
            }}
          />
        </p>
        <p className="fb-muted" id={`${ids}-next-hint`}>
          {format("label.nextStepHint")}
        </p>
      </Disclosure>

      {interrupted && (
        <p className="fb-warning" role="status">
          {format("panel.previousEnded")}
        </p>
      )}
      {failed !== null && <CommandFailed />}
      <div className="fb-controls">
        <button
          type="button"
          className="fb-btn fb-btn-primary"
          onClick={() => {
            onStarting();
            void run("start", "session.start", { draft: payload() }).then((result) => {
              if (!result.ok && result.code === "invalid_state") onConflict();
            });
          }}
        >
          {format("label.start")}
        </button>
        <button type="button" className="fb-btn" onClick={onBack}>
          {format("label.back")}
        </button>
      </div>
    </Page>
  );
}
