import { focusHolds } from "@/lib/dom/panelFocus";
import { useFrameRetry } from "@/lib/react/useFrames";
import { HandNoteHost, NoteCard, NoteContent } from "@/components/layout/FeedbackLayout";
import { Button } from "@/components/ui/Button";
import { ICON } from "@/lib/theme/icons";
import { sleep } from "@arden-hq/std/sleep";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { AnimatePresence } from "motion/react";
import { useExitDeadline } from "@/lib/motion/presence";
import { EXIT_FAST } from "@/lib/motion/tokens";
import { handNoteBridge } from "@/lib/desktop/bridge";
import { ArdenMark } from "@/components/brand/ArdenMark";
import { NoteInput } from "@/components/ui/NoteField";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { useLatest } from "@/lib/react/useLatest";
import { usePollLoop } from "@/lib/react/usePollLoop";
import { useTimeout } from "@/lib/react/useTimeout";
import { useThemeEffect } from "@/hooks/useThemeEffect";
import { useCornerProfileEffect } from "@/hooks/useCornerProfileEffect";
import { cancelRun, getChatHistoryApi } from "@/api/chat";
import { archiveSessionApi, handCaptureApi, revertSessionApi } from "@/api/sessions";
import { captureOutcome, type CaptureForward, CAPTURE_OUTCOME_KIND } from "@/app/handNoteOutcome";
import { useStore } from "@/stores";
import { loadPrefs } from "@/stores/prefs";
import { useSubscription } from "@/lib/react/useSubscription";
import { HAND_CAPTURE_RESPONSE_KIND } from "@/lib/protocolValues/sessions";
import { KEY } from "@/lib/dom/keys";

const HAND_NOTE_PRESENTATION_KIND = {
  captured: "captured",
  permissionNeeded: "permission-needed"
} as const;
type HandNotePresentationKind =
  (typeof HAND_NOTE_PRESENTATION_KIND)[keyof typeof HAND_NOTE_PRESENTATION_KIND];
const CAPTURE_MEDIA_TYPE = "image/jpeg";

type Capture = {
  captureId: string;
  image: { mediaType: typeof CAPTURE_MEDIA_TYPE; data: string };
  appName: string;
};

const NOTE_KIND = {
  failed: "failed",
  idle: "idle",
  permission: "permission",
  answered: "answered",
  field: "field",
  sending: "sending",
  looking: "looking",
  undone: "undone"
} as const;

type Note =
  | { kind: typeof NOTE_KIND.idle }
  | { kind: typeof NOTE_KIND.permission }
  | { kind: typeof NOTE_KIND.field; capture: Capture }
  | { kind: typeof NOTE_KIND.sending; capture: Capture }
  | { kind: typeof NOTE_KIND.looking; capture: Capture; sessionId: string }
  | {
      kind: typeof NOTE_KIND.answered;
      capture: Capture;
      sessionId: string;
      line: string;
      forwarded: CaptureForward | undefined;
      stopped: boolean;
    }
  | { kind: typeof NOTE_KIND.failed; capture: Capture; message: string }
  | { kind: typeof NOTE_KIND.undone; capture: Capture; forwarded: CaptureForward | undefined };

const FIELD_MS = 2_000;
const POLL_MS = 1_000;
const POLL_LIMIT_MS = 120_000;
const STALLED_POLLS = 3;
const ANSWER_SHOWN_MS = 9_000;
const UNDONE_SHOWN_MS = 1_800;
const REVERT_ATTEMPTS = 6;
const REVERT_RETRY_MS = 500;
const PANEL_FOCUS_RACE_RETRY_FRAMES = 60;

function parseCapture(
  value: unknown
): Extract<Note, { kind: typeof NOTE_KIND.permission | typeof NOTE_KIND.field }> | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown> & { kind?: HandNotePresentationKind };
  if (record.kind === HAND_NOTE_PRESENTATION_KIND.permissionNeeded)
    return { kind: NOTE_KIND.permission };
  const image = record.image as Record<string, unknown> | undefined;
  if (
    record.kind !== HAND_NOTE_PRESENTATION_KIND.captured ||
    typeof record.captureId !== "string" ||
    typeof image?.data !== "string" ||
    image.mediaType !== CAPTURE_MEDIA_TYPE
  )
    return undefined;
  return {
    kind: NOTE_KIND.field,
    capture: {
      captureId: record.captureId,
      image: { mediaType: CAPTURE_MEDIA_TYPE, data: image.data },
      appName: typeof record.appName === "string" ? record.appName : ""
    }
  };
}

export function HandNote(): React.JSX.Element {
  useThemeEffect();
  useCornerProfileEffect();
  const bridge = handNoteBridge();
  const [note, setNote] = useState<Note>({ kind: NOTE_KIND.idle });
  const [text, setText] = useState("");
  const [deadline, setDeadline] = useState<{ at: number; ms: number } | undefined>();
  const [hovered, setHovered] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const noteKindRef = useLatest(note.kind);

  const close = useCallback(() => {
    generation.current += 1;
    if (noteKindRef.current === NOTE_KIND.idle) void bridge.close();
    setNote({ kind: NOTE_KIND.idle });
  }, [bridge, noteKindRef]);
  const hideWhenGone = () => {
    if (noteKindRef.current === NOTE_KIND.idle) void bridge.close();
  };
  const exit = useExitDeadline(
    note.kind === NOTE_KIND.idle,
    note.kind === NOTE_KIND.idle,
    EXIT_FAST.duration,
    hideWhenGone
  );
  const presence = (face?: ReactNode) => (
    <AnimatePresence key={exit.generation} onExitComplete={exit.onExitComplete}>
      {face}
    </AnimatePresence>
  );

  useSubscription(
    () =>
      bridge.onPresent((value) => {
        const next = parseCapture(value);
        if (!next) return;
        generation.current += 1;
        useStore.setState({ prefs: loadPrefs() });
        setText("");
        setHovered(false);
        if (next.kind === NOTE_KIND.permission) {
          setDeadline(undefined);
          setNote(next);
          return;
        }
        setNote(next);
        setDeadline({ at: Date.now() + FIELD_MS, ms: FIELD_MS });
      }),
    [bridge]
  );

  useSubscription(() => bridge.onCancel(() => close()), [bridge, close]);

  const send = useCallback(
    async (capture: Capture, message: string) => {
      const mine = generation.current;
      setDeadline(undefined);
      setNote({ kind: NOTE_KIND.sending, capture });
      void bridge.settle();
      try {
        const routed = await handCaptureApi({
          capture_id: capture.captureId,
          image: { media_type: capture.image.mediaType, data: capture.image.data },
          note: message.trim()
        });
        if (mine !== generation.current) return;
        if (routed.kind === HAND_CAPTURE_RESPONSE_KIND.moved)
          setNote({
            kind: NOTE_KIND.answered,
            capture,
            sessionId: routed.session_id,
            line: routed.line,
            forwarded: {
              sessionId: routed.session_id,
              name: routed.name,
              clientId: routed.client_id
            },
            stopped: false
          });
        else if (routed.line !== null)
          setNote({
            kind: NOTE_KIND.answered,
            capture,
            sessionId: routed.session_id,
            line: routed.line,
            forwarded: undefined,
            stopped: false
          });
        else setNote({ kind: NOTE_KIND.looking, capture, sessionId: routed.session_id });
      } catch {
        if (mine === generation.current) setNote({ kind: NOTE_KIND.failed, capture, message });
      }
    },
    [bridge]
  );

  const fieldCapture = note.kind === NOTE_KIND.field ? note.capture : undefined;
  useTimeout(
    () => {
      if (fieldCapture) void send(fieldCapture, text);
    },
    fieldCapture && deadline ? { at: deadline.at } : null
  );

  useFrameRetry(
    () => inputRef.current !== null && focusHolds(inputRef.current, (el) => el.focus()),
    note.kind === NOTE_KIND.field ? PANEL_FOCUS_RACE_RETRY_FRAMES : null
  );

  const looking = note.kind === NOTE_KIND.looking ? note : undefined;
  usePollLoop(
    () => {
      if (!looking) return () => null;
      const { capture, sessionId } = looking;
      const mine = generation.current;
      const started = Date.now();
      let stalledPolls = 0;
      const stop = (line: string) => {
        if (mine === generation.current)
          setNote({
            kind: NOTE_KIND.answered,
            capture,
            sessionId,
            line,
            forwarded: undefined,
            stopped: true
          });
      };
      return async () => {
        if (mine !== generation.current) return null;
        try {
          const history = await getChatHistoryApi({ sessionId, limit: 20 });
          const outcome = captureOutcome(history.messages, {
            runOpen: history.runtime.active_run !== null,
            approvals: history.runtime.pending_approvals.length
          });
          if (outcome.kind === CAPTURE_OUTCOME_KIND.stalled) stalledPolls = stalledPolls + 1;
          else stalledPolls = 0;
          if (outcome.kind === CAPTURE_OUTCOME_KIND.answered) {
            if (mine === generation.current)
              setNote({
                kind: NOTE_KIND.answered,
                capture,
                sessionId,
                line: outcome.line,
                forwarded: outcome.forwarded,
                stopped: false
              });
            return null;
          }
          if (outcome.kind === CAPTURE_OUTCOME_KIND.waiting) {
            stop("Arden asked before going on. Open the chat to answer.");
            return null;
          }
          if (stalledPolls >= STALLED_POLLS) {
            stop("Arden couldn’t finish this one. Open the chat to see why.");
            return null;
          }
        } catch {}
        if (Date.now() - started > POLL_LIMIT_MS) {
          stop("Arden is still on it. Open the chat to follow.");
          return null;
        }
        return POLL_MS;
      };
    },
    { enabled: looking !== undefined, firstMs: POLL_MS, restartOn: [note] }
  );

  const shownMs = note.kind === NOTE_KIND.answered ? ANSWER_SHOWN_MS : UNDONE_SHOWN_MS;
  const closing = (note.kind === NOTE_KIND.answered || note.kind === NOTE_KIND.undone) && !hovered;
  useTimeout(() => close(), closing ? shownMs : null, { restartOn: [note.kind] });

  const undo = async (
    capture: Capture,
    sessionId: string,
    forwarded: CaptureForward | undefined
  ) => {
    generation.current += 1;
    setNote({ kind: NOTE_KIND.undone, capture, forwarded });
    if (forwarded === undefined) {
      await archiveSessionApi(sessionId, { stop: true }).catch(() => undefined);
      return;
    }
    await cancelRun(null, forwarded.sessionId).catch(() => undefined);
    for (let attempt = 0; attempt < REVERT_ATTEMPTS; attempt += 1) {
      const reverted = await revertSessionApi(forwarded.sessionId, {
        messageId: forwarded.clientId
      }).then(
        () => true,
        () => false
      );
      if (reverted) return;
      await sleep(REVERT_RETRY_MS);
    }
  };

  const onType = (value: string) => {
    setText(value);
    setDeadline(undefined);
  };

  if (note.kind === NOTE_KIND.idle) return presence();

  if (note.kind === NOTE_KIND.permission)
    return presence(
      <HandNoteHost key="permission">
        <section className="hand-note__card hand-note__answer" data-plain="true">
          <NoteCard kind="permission">
            <NoteContent
              head={<NoteHead where="Screen Recording" />}
              body={
                <p className="hand-note__body">
                  Allow Screen Recording so Arden can take one picture of the front window when you
                  press ⇧ and both ⌘.
                </p>
              }
              actions={
                <div className="hand-note__actions">
                  <Button
                    size="2xs"
                    textRole="inline"
                    variant="ghost"
                    tone="accent"
                    onClick={() => void bridge.openScreenRecording().finally(close)}
                  >
                    Open Settings
                  </Button>
                  <Button size="2xs" textRole="inline" variant="ghost" onClick={close}>
                    Not now
                  </Button>
                </div>
              }
            />
          </NoteCard>
        </section>
      </HandNoteHost>
    );

  const src = `data:${note.capture.image.mediaType};base64,${note.capture.image.data}`;

  if (note.kind === NOTE_KIND.field)
    return presence(
      <HandNoteHost key="field">
        <img
          className="hand-note__shot"
          src={src}
          alt={`Screenshot of ${note.capture.appName || "the front window"}`}
        />
        <section className="hand-note__card hand-note__field">
          <NoteCard kind="field">
            <NoteInput
              ref={inputRef}
              value={text}
              placeholder="Add a note…"
              aria-label="Note for Arden"
              onChange={(event) => onType(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === KEY.enter) void send(note.capture, text);
              }}
            />
            {deadline && (
              <div className="hand-note__clock" aria-hidden="true">
                <i key={deadline.at} style={{ animationDuration: `${deadline.ms}ms` }} />
              </div>
            )}
            <div className="hand-note__meta">
              <span>{deadline ? "Sends by itself" : "Enter sends"}</span>
              <span>Esc cancels</span>
            </div>
          </NoteCard>
        </section>
      </HandNoteHost>
    );

  const where =
    note.kind === NOTE_KIND.answered && !note.stopped ? destination(note.forwarded) : undefined;
  return presence(
    <HandNoteHost key="answer">
      <section
        className="hand-note__card hand-note__answer"
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
      >
        <NoteCard kind="answer">
          <img className="hand-note__thumb" src={src} alt="" />
          <NoteContent
            head={<NoteHead where={where} />}
            body={
              <div className="hand-note__body">
                <BlurSwap variant="block" swapKey={note.kind}>
                  <NoteBody
                    note={note}
                    onRetry={() =>
                      void send(note.capture, note.kind === NOTE_KIND.failed ? note.message : "")
                    }
                  />
                </BlurSwap>
              </div>
            }
            actions={
              note.kind === NOTE_KIND.answered && (
                <div className="hand-note__actions">
                  <Button
                    size="2xs"
                    textRole="inline"
                    variant="ghost"
                    tone="accent"
                    onClick={() => {
                      void bridge.openChat(note.forwarded?.sessionId ?? note.sessionId);
                      close();
                    }}
                  >
                    Open
                  </Button>
                  <Button
                    size="2xs"
                    textRole="inline"
                    variant="ghost"
                    onClick={() => void undo(note.capture, note.sessionId, note.forwarded)}
                  >
                    Undo
                  </Button>
                </div>
              )
            }
          />
        </NoteCard>
      </section>
    </HandNoteHost>
  );
}

function destination(forwarded: CaptureForward | undefined): string {
  return forwarded === undefined ? "new chat" : `moved to ${forwarded.name}`;
}

function NoteHead({ where }: { where?: ReactNode }) {
  return (
    <div className="hand-note__head">
      <ArdenMark size={ICON.XS} />
      <span>{where ? <>Arden, {where}</> : "Arden"}</span>
    </div>
  );
}

function NoteBody({
  note,
  onRetry
}: {
  note: Exclude<
    Note,
    { kind: typeof NOTE_KIND.idle | typeof NOTE_KIND.permission | typeof NOTE_KIND.field }
  >;
  onRetry: () => void;
}) {
  switch (note.kind) {
    case NOTE_KIND.sending:
    case NOTE_KIND.looking:
      return <span className="hand-note__looking">Looking</span>;
    case NOTE_KIND.answered:
      return <span>{note.line}</span>;
    case NOTE_KIND.failed:
      return (
        <span>
          Couldn’t hand it over.{" "}
          <Button size="2xs" textRole="inline" variant="ghost" onClick={onRetry}>
            Try again
          </Button>
        </span>
      );
    case NOTE_KIND.undone:
      return note.forwarded === undefined ? (
        <span>Undone. The chat was removed.</span>
      ) : (
        <span>Undone. Taken back out of {note.forwarded.name}.</span>
      );
  }
}
