/**
 * The four views that render a live session: active (F3, §4.2), paused (F9, §4.3), the
 * continue card (F8, §4.4) and the break (F7, §4.5).
 *
 * The panel derives no session facts. Every value here comes from the snapshot; a control
 * sends one command and then waits for the next snapshot (§1, §2.2).
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { format } from "../../core/messages";
import { formatDuration, type SnapshotSession, type UiSnapshot } from "../../core/session";
import { isPlainObject } from "../../core/storage/validate";
import { formatClock, minutesLeft, msLeft, useMinuteTick } from "../shared/minutes";
import { userText } from "../shared/text";
import {
  CommandFailed,
  Disclosure,
  InlineConfirm,
  MinutesChooser,
  Monitoring,
  Notices,
  NotYet,
  Page,
  statusKeyFor,
  StatusLine,
  useCommand,
  useHeadingFocus,
  useReturnFocus,
  type RunResult,
} from "./parts";

/**
 * The remaining time to show, in milliseconds, from the snapshot alone.
 *
 * Whenever the session clock is stopped the engine publishes `pausedAt` — the moment it
 * stopped — and freezes `endsAt` at `pausedAt + remaining`, so the frozen remainder is
 * `endsAt − pausedAt`: two fields of the same snapshot, with no clock in it. The presence of
 * `pausedAt` is the whole test; there is no state to check, because PAUSED and ON_BREAK are
 * the same fact here (D-055, API_CONTRACTS §6). Day 13 could only do this for PAUSED, since
 * a break's snapshot carried no `pausedAt`; Day 14 fixed that in the builder.
 *
 * Reading it as `endsAt − now` instead makes the number fall by a minute every minute the
 * clock is stopped, because the snapshot is only republished when its content changes and
 * sitting in a pause or a break changes nothing. That is the engine bug PANEL_SPEC §2.3
 * predicted would show up here; see the Day 13 report. Using the pair is not a second freeze
 * and derives no new fact.
 */
export function remainingMsOf(session: SnapshotSession, now: number): number {
  if (session.pausedAt !== undefined) return Math.max(0, session.endsAt - session.pausedAt);
  return msLeft(session.endsAt, now);
}

const BREAK_CHOICES = [5, 10, 15] as const;
/** The mute a single click asks for (BR-7's shortest choice); the chooser is Day 20. */
const MUTE_MINUTES = 15;
const ADD_CHOICES = [15, 30, 60] as const;
/** The longest break on offer: under this much time left, BR-2 shortens it. */
const LONGEST_BREAK = 15;

type Run = (
  control: string,
  type: Parameters<ReturnType<typeof useCommand>["run"]>[1],
  payload: unknown,
) => Promise<RunResult>;

/**
 * FR-S7: a button-labelled field. Activating it opens the input; Enter or blur saves with
 * `session.updateNote`; Escape closes it.
 *
 * The closed field renders `value` — the snapshot's — and never `text`, so there is no window,
 * however short, in which the panel shows a value the engine has not accepted (§1, §2.2). `text`
 * exists only while the input is open, as the buffer the user is typing into. A refused save
 * therefore needs no revert: the field was never showing the typed text in the first place, and
 * §4.7 appears beside it.
 */
function InlineEdit({
  label,
  value,
  field,
  run,
  failed,
}: {
  label: string;
  value: string;
  field: "objective" | "nextStep";
  run: Run;
  failed: string | null;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value);
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const saving = useRef(false);

  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);

  const close = (): void => {
    setEditing(false);
    saving.current = false;
    button.current?.focus();
  };

  const save = (): void => {
    if (saving.current) return;
    saving.current = true;
    const next = text;
    close();
    if (next === value) return;
    void run(field, "session.updateNote", { [field]: next });
  };

  if (!editing) {
    return (
      <div className="fb-field">
        <button
          type="button"
          className="fb-btn"
          ref={button}
          onClick={() => {
            setText(value);
            setEditing(true);
          }}
        >
          <span className="fb-label">{label}</span> <span className="fb-value">{userText(field, value)}</span>
        </button>
        {failed === field && <CommandFailed />}
      </div>
    );
  }

  return (
    <div className="fb-field">
      <label className="fb-label" htmlFor={`fb-edit-${field}`}>
        {label}
      </label>
      <input
        id={`fb-edit-${field}`}
        type="text"
        ref={input}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
        }}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            save();
          } else if (event.key === "Escape") {
            event.stopPropagation();
            close();
          }
        }}
      />
    </div>
  );
}

/**
 * The remaining time, in words.
 *
 * No progress bar. A bar drawn from `plannedMin` would be wrong the moment the session is
 * extended or capped — `plannedMin` is the length that was planned, not the length that is
 * running — and an `aria-hidden` bar showing a different figure from the sentence next to it is
 * exactly the kind of second, silently-derived fact §1 forbids the panel from inventing.
 */
function TimeLeft({ session, now }: { session: SnapshotSession; now: number }) {
  const ms = remainingMsOf(session, now);
  return <p className="fb-muted">{format("label.timeLeft", { timeLeft: formatDuration(ms) })}</p>;
}

/** The End session… confirm (U4), shared by every session view. */
function EndSession({ run, failed }: { run: Run; failed: string | null }) {
  const [asking, setAsking] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  useReturnFocus(asking, opener);
  if (!asking) {
    return (
      <>
        <button
          type="button"
          className="fb-btn"
          ref={opener}
          onClick={() => {
            setAsking(true);
          }}
        >
          {format("label.endSessionMenu")}
        </button>
        {failed === "stop" && <CommandFailed />}
      </>
    );
  }
  return (
    <InlineConfirm
      question={format("stop.confirm")}
      safeLabel={format("stop.keepGoing")}
      confirmLabel={format("action.stop")}
      onCancel={() => {
        setAsking(false);
      }}
      onConfirm={() => {
        setAsking(false);
        void run("stop", "session.stop", {});
      }}
    />
  );
}

/** "Add time" / "Change length" (F9). */
function AddTime({ run, failed, legend }: { run: Run; failed: string | null; legend: string }) {
  const [open, setOpen] = useState(false);
  const [capped, setCapped] = useState<number | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  useReturnFocus(open, opener);
  const close = (): void => {
    setOpen(false);
  };
  if (!open) {
    return (
      <>
        <button
          type="button"
          className="fb-btn"
          ref={opener}
          onClick={() => {
            setOpen(true);
          }}
        >
          {legend}
        </button>
        {capped !== null && <p className="fb-muted">{format("extend.capped", { time: formatClock(capped) })}</p>}
        {failed === "extend" && <CommandFailed />}
      </>
    );
  }
  return (
    <MinutesChooser
      legend={legend}
      choices={ADD_CHOICES}
      choiceKey="label.addTime"
      min={5}
      max={120}
      onCancel={close}
      onChoose={(minutes) => {
        close();
        void run("extend", "session.extend", { minutes }).then((result) => {
          const data: unknown = result.ok ? result.data : undefined;
          const at = isPlainObject(data) ? data.cappedAt : undefined;
          setCapped(typeof at === "number" ? at : null);
        });
      }}
    />
  );
}

/**
 * FR-R1's recovery card. `onDismissed` is called after the card is gone, because dismissing it
 * destroys the focused control: without that hand-off a keyboard user who presses Dismiss is
 * returned to `<body>` and has to tab in from the top of the document again (UX_GUIDELINES §7).
 * Found by the Day 13 review's m7 test, which covers Dismiss by keyboard.
 */
function Recovery({ session, onDismissed }: { session: SnapshotSession; onDismissed: () => void }) {
  const [shown, setShown] = useState(true);
  if (!shown) return null;
  // FR-R1 order, without the live-title line: the snapshot carries no titles (§6).
  const line =
    session.nextStep !== undefined && session.nextStep !== ""
      ? format("recovery.nextStep", { task: session.taskLabel, nextStep: session.nextStep })
      : format("recovery.objective", { task: session.taskLabel, objective: session.objective });
  return (
    <div className="fb-card">
      <h2 className="fb-task">{format("recovery.title")}</h2>
      <p className="fb-muted">{line}</p>
      <button
        type="button"
        className="fb-btn"
        onClick={() => {
          setShown(false);
          onDismissed();
        }}
      >
        {format("label.dismiss")}
      </button>
    </div>
  );
}

/**
 * FR-I5's action set, shown while a check-in is waiting (`status === "drifted"`).
 *
 * UX_GUIDELINES F4 gives the notification two buttons and the panel the whole set, so
 * this is where "Back to task", "This is relevant", a break, a mute and ending the
 * session all live. Every one of them is an ordinary button in the document order, so
 * the card is reachable and operable by keyboard with no key handling of its own (2.1.1);
 * the break chooser and the end-session confirm are the components the other views use,
 * so focus behaves the same way here as everywhere else.
 *
 * **One of them depends on an id the panel may not have.** A response names the
 * intervention it answers, and the snapshot carries that id only while the check-in's
 * own episode is open and the worker that delivered it is the one that published. After
 * a worker restart it is absent — but "Back to task" stays live anyway (D-074): going
 * back to the task is *navigation*, not a response, and the contract already carries
 * `recovery.focusLastTab` for it, so the panel falls back to that and skips only the
 * response-recording. (An earlier version of this comment said the action went
 * `aria-disabled` without an id; D-074 reversed that, and
 * `tests/unit/ui/checkin.test.tsx` asserts `aria-disabled` is null on this path.)
 * "This is relevant" is the one that does what every unimplemented control in this panel
 * does — `aria-disabled`, in the tab order, with its reason read out: it goes through
 * `session.addRelevant`, which this build does not have.
 */
function CheckIn({
  session,
  run,
  failed,
  onBreak,
}: {
  session: SnapshotSession;
  run: Run;
  failed: string | null;
  onBreak: () => void;
}) {
  const checkIn = session.checkIn;
  return (
    <div className="fb-card">
      <p className="fb-muted">{format("panel.checkIn", { task: session.taskLabel })}</p>
      <ul className="fb-menu">
        <li>
          <button
            type="button"
            className="fb-btn fb-btn-primary"
            onClick={() => {
              // With a check-in to name, the response is recorded as well as acted on.
              // Without one — the worker restarted, and the `pending` it had was dropped
              // uncounted (D-069) — the navigation still happens through
              // `recovery.focusLastTab`, and nothing is recorded, because there is no
              // intervention left to record it against and inventing one would be a
              // false record. Going back to the task is not a favour the panel withholds
              // for want of an id.
              if (checkIn === undefined) void run("back", "recovery.focusLastTab", {});
              else
                void run("back", "intervention.respond", { interventionId: checkIn.interventionId, response: "back" });
            }}
          >
            {format("action.back")}
          </button>
          {failed === "back" && <CommandFailed />}
        </li>
        <NotYet label={format("action.relevant")} />
        <li>
          <button type="button" className="fb-btn" onClick={onBreak}>
            {format("action.break")}
          </button>
        </li>
        <li>
          <button
            type="button"
            className="fb-btn"
            onClick={() => {
              void run("mute", "mute.set", { minutes: MUTE_MINUTES });
            }}
          >
            {format("action.mute")}
          </button>
          {failed === "mute" && <CommandFailed />}
        </li>
        <li>
          <EndSession run={run} failed={failed} />
        </li>
      </ul>
    </div>
  );
}

function Muted({ mutedUntil, run, failed }: { mutedUntil: number; run: Run; failed: string | null }) {
  return (
    <div className="fb-field">
      <p className="fb-muted">{format("mute.status", { time: formatClock(mutedUntil) })}</p>
      <ul className="fb-menu">
        <li>
          <button
            type="button"
            className="fb-btn"
            onClick={() => {
              // BR-7: 0 is "unmute". The user's own choice takes effect at once (§1.4).
              void run("unmute", "mute.set", { minutes: 0 });
            }}
          >
            {format("mute.unmute")}
          </button>
          {failed === "unmute" && <CommandFailed />}
        </li>
      </ul>
    </div>
  );
}

function ActiveView({
  session,
  run,
  failed,
  focusHeading,
}: {
  session: SnapshotSession;
  run: Run;
  failed: string | null;
  focusHeading: () => void;
}) {
  const now = useMinuteTick(session.endsAt);
  const [breaking, setBreaking] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  useReturnFocus(breaking, opener);
  const left = minutesLeft(session.endsAt, now);
  const close = (): void => {
    setBreaking(false);
  };
  return (
    <>
      <p className="fb-field">
        <span className="fb-label">{format("label.task")}</span>
        <span className="fb-task">{userText("task", session.taskLabel)}</span>
      </p>
      <InlineEdit label={format("label.goal")} value={session.objective} field="objective" run={run} failed={failed} />
      <TimeLeft session={session} now={now} />
      <InlineEdit
        label={format("label.nextStep")}
        value={session.nextStep ?? ""}
        field="nextStep"
        run={run}
        failed={failed}
      />
      {session.mutedUntil !== undefined && <Muted mutedUntil={session.mutedUntil} run={run} failed={failed} />}
      {session.status === "drifted" && (
        <CheckIn
          session={session}
          run={run}
          failed={failed}
          onBreak={() => {
            setBreaking(true);
          }}
        />
      )}
      {session.status === "recovering" && <Recovery session={session} onDismissed={focusHeading} />}
      <div className="fb-controls">
        {breaking ? (
          <MinutesChooser
            legend={format("label.breakLength")}
            choices={BREAK_CHOICES}
            choiceKey="label.minutes"
            actionLabel={format("label.startBreak")}
            showOther
            min={1}
            max={60}
            note={left < LONGEST_BREAK ? format("break.shortened", { time: formatClock(session.endsAt) }) : undefined}
            onCancel={close}
            onChoose={(minutes) => {
              close();
              void run("break", "break.start", { minutes });
            }}
          />
        ) : (
          <>
            <button
              type="button"
              className="fb-btn fb-btn-primary"
              ref={opener}
              onClick={() => {
                setBreaking(true);
              }}
            >
              {format("action.break")}
            </button>
            {failed === "break" && <CommandFailed />}
          </>
        )}
        <button
          type="button"
          className="fb-btn"
          onClick={() => {
            void run("pause", "session.pause", {});
          }}
        >
          {format("label.pauseSession")}
        </button>
        {failed === "pause" && <CommandFailed />}
        <Disclosure label={format("label.more")}>
          <ul className="fb-menu">
            <li>
              <button
                type="button"
                className="fb-btn"
                onClick={() => {
                  void run("extend", "session.extend", { minutes: 15 });
                }}
              >
                {format("label.addTime", { minutes: 15 })}
              </button>
              {failed === "extend" && <CommandFailed />}
            </li>
            <li>
              <button
                type="button"
                className="fb-btn"
                onClick={() => {
                  void run("mute", "mute.set", { minutes: MUTE_MINUTES });
                }}
              >
                {format("action.mute")}
              </button>
              {failed === "mute" && <CommandFailed />}
            </li>
            <NotYet label={format("label.viewRecorded")} />
            <li>
              <EndSession run={run} failed={failed} />
            </li>
          </ul>
        </Disclosure>
      </div>
    </>
  );
}

function PausedView({ session, run, failed }: { session: SnapshotSession; run: Run; failed: string | null }) {
  // Frozen while PAUSED, so there is no boundary to wake up for.
  const now = useMinuteTick(undefined);
  return (
    <>
      <p className="fb-task">{userText("task", session.taskLabel)}</p>
      <TimeLeft session={session} now={now} />
      <div className="fb-controls">
        <button
          type="button"
          className="fb-btn fb-btn-primary"
          onClick={() => {
            void run("resume", "session.resume", {});
          }}
        >
          {format("label.resumeSession")}
        </button>
        {failed === "resume" && <CommandFailed />}
        <AddTime run={run} failed={failed} legend={format("label.addTime", { minutes: 15 })} />
        <EndSession run={run} failed={failed} />
      </div>
    </>
  );
}

function ContinueCard({
  session,
  at,
  run,
  failed,
}: {
  session: SnapshotSession;
  at: number;
  run: Run;
  failed: string | null;
}) {
  const now = useMinuteTick(undefined);
  /*
   * Rounded to whole minutes, but never to zero. The engine only opens this card after the
   * away-threshold has passed — 10 minutes, or 30 on an allow-listed site (ADR-0006 / the Day 10
   * attention rules) — so "You were away for 0 minutes" cannot be true, and reads as a bug to the
   * one person who can see that it is one. A figure under a minute can still reach the panel: the
   * card's `at` is the snapshot's publication time, not the moment the engine decided, and a clock
   * change between the two is the user's to make. One minute is the honest floor in that case.
   */
  const awayMin = session.awaySince === undefined ? null : Math.max(1, Math.round((at - session.awaySince) / 60_000));
  return (
    <>
      {awayMin !== null && (
        <p className="fb-muted">
          {format("continue.panel", {
            awayMin,
            task: session.taskLabel,
            timeLeft: formatDuration(remainingMsOf(session, now)),
          })}
        </p>
      )}
      <div className="fb-controls">
        <button
          type="button"
          className="fb-btn fb-btn-primary"
          onClick={() => {
            void run("continue", "session.continue", {});
          }}
        >
          {format("continue.confirm")}
        </button>
        {failed === "continue" && <CommandFailed />}
        <AddTime run={run} failed={failed} legend={format("label.changeLength")} />
        <EndSession run={run} failed={failed} />
      </div>
    </>
  );
}

function BreakView({ session, run, failed }: { session: SnapshotSession; run: Run; failed: string | null }) {
  return (
    <>
      <p className="fb-task">{userText("task", session.taskLabel)}</p>
      {session.breakEndsAt !== undefined && (
        <p className="fb-muted">{format("break.started", { time: formatClock(session.breakEndsAt) })}</p>
      )}
      <div className="fb-controls">
        <button
          type="button"
          className="fb-btn fb-btn-primary"
          onClick={() => {
            void run("endBreak", "break.end", {});
          }}
        >
          {format("label.endBreak")}
        </button>
        {failed === "endBreak" && <CommandFailed />}
        <button
          type="button"
          className="fb-btn"
          onClick={() => {
            void run("extendBreak", "break.extend", { minutes: 5 });
          }}
        >
          {format("label.plus5")}
        </button>
        {failed === "extendBreak" && <CommandFailed />}
      </div>
    </>
  );
}

/**
 * §4: exactly one view renders, chosen from the snapshot alone.
 *
 * The page, the status line and the monitoring notice live here rather than inside each view, so
 * that moving between views does not unmount them. That matters for one of them in particular:
 * `StatusLine`'s `role="status"` region is only announced when a live region that was *already*
 * in the document has its text changed. A view that brought its own region with it would mount a
 * fresh one on every state change, and a screen-reader user would hear nothing at the exact
 * moments UX_GUIDELINES §4 says they must — the drift check-in and the return.
 */
export function SessionViews({ snapshot }: { snapshot: UiSnapshot & { session: SnapshotSession } }) {
  const { session } = snapshot;
  const { failed, run } = useCommand(snapshot);
  const heading = useRef<HTMLHeadingElement>(null);
  useHeadingFocus(snapshot, heading);
  // `useCallback`, not an inline arrow: the ref is read when the user presses Dismiss, never
  // while rendering, and this is how that is said in a way the react-hooks rules can check.
  const focusHeading = useCallback(() => {
    heading.current?.focus();
  }, []);
  return (
    <Page heading={format("panel.session.title")} headingRef={heading}>
      <StatusLine statusKey={statusKeyFor(session)} />
      <Monitoring />
      <Notices notices={snapshot.notices} />
      <SessionBody snapshot={snapshot} run={run} failed={failed} focusHeading={focusHeading} />
    </Page>
  );
}

/** The view itself, below the heading and the status line that outlive it. */
function SessionBody({
  snapshot,
  run,
  failed,
  focusHeading,
}: {
  snapshot: UiSnapshot & { session: SnapshotSession };
  run: Run;
  failed: string | null;
  focusHeading: () => void;
}): ReactNode {
  const { session } = snapshot;
  if (session.state === "ON_BREAK") return <BreakView session={session} run={run} failed={failed} />;
  if (session.state === "PAUSED") {
    return session.awaitingContinue ? (
      <ContinueCard session={session} at={snapshot.at} run={run} failed={failed} />
    ) : (
      <PausedView session={session} run={run} failed={failed} />
    );
  }
  return <ActiveView session={session} run={run} failed={failed} focusHeading={focusHeading} />;
}
