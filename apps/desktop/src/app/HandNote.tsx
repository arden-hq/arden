import { RUNTIME_RUN } from "@arden-hq/protocol/chat";
import { CAPTURE_LINE } from "@arden-hq/protocol/sessions";
import { REVERT_TO, SESSION_TARGET } from "@arden-hq/protocol/sessions";
import { focusHolds } from "@/lib/dom/panelFocus";
import { useFrameRetry } from "@/lib/react/useFrames";
import { HandNoteHost, NoteCard, NoteContent } from "@/components/layout/FeedbackLayout";
import { CardHead } from "@/components/ui/CardParts";
import { Countdown } from "@/components/layout/Countdown";
import { FloatingCard } from "@/components/layout/FloatingCard";
import { MetaPair } from "@/components/ui/MetaPair";
import { PendingText } from "@/components/ui/PendingText";
import { ShotImage } from "@/components/layout/ShotImage";
import { ArdenMark } from "@/components/brand/ArdenMark";
import { ICON } from "@/lib/theme/icons";
import { Button } from "@/components/ui/Button";
import { sleep } from "@arden-hq/std/sleep";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { AnimatePresence } from "motion/react";
import { useExitDeadline } from "@/lib/motion/presence";
import { EXIT_FAST } from "@/lib/motion/tokens";
import { handNoteBridge } from "@/lib/desktop/bridge";
import { NoteInput } from "@/components/ui/NoteField";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { useLatest } from "@/lib/react/useLatest";
import { usePollLoop } from "@/lib/react/usePollLoop";
import { useTimeout } from "@/lib/react/useTimeout";
import { useThemeEffect } from "@/hooks/useThemeEffect";
import { useCornerProfileEffect } from "@/hooks/useCornerProfileEffect";
import { cancelRun, getChatHistoryApi } from "@/api/chat";
import { archiveSessionApi, handCaptureApi, revertSessionApi } from "@/api/sessions";
import { captureOutcome, type CaptureForward } from "@/app/handNoteOutcome";
import { useStore } from "@/stores";
import { loadPrefs } from "@/stores/prefs";
import { useSubscription } from "@/lib/react/useSubscription";

type HandNotePresentationKind = "captured" | "permission-needed";
const CAPTURE_MEDIA_TYPE = "image/jpeg";

type Capture = {
  captureId: string;
  image: { mediaType: typeof CAPTURE_MEDIA_TYPE; data: string };
  appName: string;
};

type Note =
  | { kind: "idle" }
  | { kind: "permission" }
  | { kind: "field"; capture: Capture }
  | { kind: "sending"; capture: Capture }
  | { kind: "looking"; capture: Capture; sessionId: string }
  | {
      kind: "answered";
      capture: Capture;
      sessionId: string;
      line: string;
      forwarded: CaptureForward | undefined;
      stopped: boolean;
    }
  | { kind: "failed"; capture: Capture; message: string }
  | { kind: "undone"; capture: Capture; forwarded: CaptureForward | undefined };

const FIELD_MS = 2_000;
const POLL_MS = 1_000;
const POLL_LIMIT_MS = 120_000;
const STALLED_POLLS = 3;
const ANSWER_SHOWN_MS = 9_000;
const UNDONE_SHOWN_MS = 1_800;
const REVERT_ATTEMPTS = 6;
const REVERT_RETRY_MS = 500;
const PANEL_FOCUS_RACE_RETRY_FRAMES = 60;

function parseCapture(value: unknown): Extract<Note, { kind: "permission" | "field" }> | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown> & { kind?: HandNotePresentationKind };
  if (record.kind === "permission-needed") return { kind: "permission" };
  const image = record.image as Record<string, unknown> | undefined;
  if (
    record.kind !== "captured" ||
    typeof record.captureId !== "string" ||
    typeof image?.data !== "string" ||
    image.mediaType !== CAPTURE_MEDIA_TYPE
  )
    return undefined;
  return {
    kind: "field",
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
  const [note, setNote] = useState<Note>({ kind: "idle" });
  const [text, setText] = useState("");
  const [deadline, setDeadline] = useState<{ at: number; ms: number } | undefined>();
  const [hovered, setHovered] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const noteKindRef = useLatest(note.kind);

  const close = useCallback(() => {
    generation.current += 1;
    if (noteKindRef.current === "idle") void bridge.close();
    setNote({ kind: "idle" });
  }, [bridge, noteKindRef]);
  const hideWhenGone = () => {
    if (noteKindRef.current === "idle") void bridge.close();
  };
  const exit = useExitDeadline(
    note.kind === "idle",
    note.kind === "idle",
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
        if (next.kind === "permission") {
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
      setNote({ kind: "sending", capture });
      void bridge.settle();
      try {
        const routed = await handCaptureApi({
          capture_id: capture.captureId,
          image: { media_type: capture.image.mediaType, data: capture.image.data },
          note: message.trim()
        });
        if (mine !== generation.current) return;
        if (routed.kind === "moved")
          setNote({
            kind: "answered",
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
        else if (routed.line.kind === CAPTURE_LINE.line)
          setNote({
            kind: "answered",
            capture,
            sessionId: routed.session_id,
            line: routed.line.text,
            forwarded: undefined,
            stopped: false
          });
        else setNote({ kind: "looking", capture, sessionId: routed.session_id });
      } catch {
        if (mine === generation.current) setNote({ kind: "failed", capture, message });
      }
    },
    [bridge]
  );

  const fieldCapture = note.kind === "field" ? note.capture : undefined;
  useTimeout(
    () => {
      if (fieldCapture) void send(fieldCapture, text);
    },
    fieldCapture && deadline ? { at: deadline.at } : null
  );

  useFrameRetry(
    () => inputRef.current !== null && focusHolds(inputRef.current, (el) => el.focus()),
    note.kind === "field" ? PANEL_FOCUS_RACE_RETRY_FRAMES : null
  );

  const looking = note.kind === "looking" ? note : undefined;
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
            kind: "answered",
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
            runOpen: history.runtime.active_run.kind === RUNTIME_RUN.active,
            approvals: history.runtime.pending_approvals.length
          });
          if (outcome.kind === "stalled") stalledPolls = stalledPolls + 1;
          else stalledPolls = 0;
          if (outcome.kind === "answered") {
            if (mine === generation.current)
              setNote({
                kind: "answered",
                capture,
                sessionId,
                line: outcome.line,
                forwarded: outcome.forwarded,
                stopped: false
              });
            return null;
          }
          if (outcome.kind === "waiting") {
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

  const shownMs = note.kind === "answered" ? ANSWER_SHOWN_MS : UNDONE_SHOWN_MS;
  const closing = (note.kind === "answered" || note.kind === "undone") && !hovered;
  useTimeout(() => close(), closing ? shownMs : null, { restartOn: [note.kind] });

  const undo = async (
    capture: Capture,
    sessionId: string,
    forwarded: CaptureForward | undefined
  ) => {
    generation.current += 1;
    setNote({ kind: "undone", capture, forwarded });
    if (forwarded === undefined) {
      await archiveSessionApi(sessionId, { stop: true }).catch(() => undefined);
      return;
    }
    await cancelRun(null, forwarded.sessionId).catch(() => undefined);
    for (let attempt = 0; attempt < REVERT_ATTEMPTS; attempt += 1) {
      const reverted = await revertSessionApi({
        target: { kind: SESSION_TARGET.session, session_id: forwarded.sessionId },
        to: { kind: REVERT_TO.message, message_id: forwarded.clientId }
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

  if (note.kind === "idle") return presence();

  if (note.kind === "permission")
    return presence(
      <HandNoteHost key="permission">
        <FloatingCard>
          <NoteCard kind="permission">
            <NoteContent
              head={<NoteHead where="Screen Recording" />}
              body="Allow Screen Recording so Arden can take one picture of the front window when you press ⇧ and both ⌘."
              actions={
                <>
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
                </>
              }
            />
          </NoteCard>
        </FloatingCard>
      </HandNoteHost>
    );

  const src = `data:${note.capture.image.mediaType};base64,${note.capture.image.data}`;

  if (note.kind === "field")
    return presence(
      <HandNoteHost key="field">
        <ShotImage
          size="frame"
          src={src}
          alt={`Screenshot of ${note.capture.appName || "the front window"}`}
        />
        <FloatingCard>
          <NoteCard kind="field">
            <NoteInput
              ref={inputRef}
              value={text}
              placeholder="Add a note…"
              aria-label="Note for Arden"
              onChange={(event) => onType(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void send(note.capture, text);
              }}
            />
            {deadline && <Countdown at={deadline.at} ms={deadline.ms} />}
            <MetaPair start={deadline ? "Sends by itself" : "Enter sends"} end="Esc cancels" />
          </NoteCard>
        </FloatingCard>
      </HandNoteHost>
    );

  const where = note.kind === "answered" && !note.stopped ? destination(note.forwarded) : undefined;
  return presence(
    <HandNoteHost key="answer">
      <FloatingCard onHover={setHovered}>
        <NoteCard kind="answer">
          <ShotImage size="thumb" src={src} alt="" />
          <NoteContent
            head={<NoteHead where={where} />}
            body={
              <BlurSwap variant="block" swapKey={note.kind}>
                <NoteBody
                  note={note}
                  onRetry={() =>
                    void send(note.capture, note.kind === "failed" ? note.message : "")
                  }
                />
              </BlurSwap>
            }
            actions={
              note.kind === "answered" && (
                <>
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
                </>
              )
            }
          />
        </NoteCard>
      </FloatingCard>
    </HandNoteHost>
  );
}

function destination(forwarded: CaptureForward | undefined): string {
  return forwarded === undefined ? "new chat" : `moved to ${forwarded.name}`;
}

function NoteHead({ where }: { where?: ReactNode }) {
  return (
    <CardHead
      tight
      lead={<ArdenMark size={ICON.XS} />}
      source={where ? `Arden, ${where}` : "Arden"}
    />
  );
}

function NoteBody({
  note,
  onRetry
}: {
  note: Exclude<Note, { kind: "idle" | "permission" | "field" }>;
  onRetry: () => void;
}) {
  switch (note.kind) {
    case "sending":
    case "looking":
      return <PendingText>Looking</PendingText>;
    case "answered":
      return <span>{note.line}</span>;
    case "failed":
      return (
        <span>
          Couldn’t hand it over.{" "}
          <Button size="2xs" textRole="inline" variant="ghost" onClick={onRetry}>
            Try again
          </Button>
        </span>
      );
    case "undone":
      return note.forwarded === undefined ? (
        <span>Undone. The chat was removed.</span>
      ) : (
        <span>Undone. Taken back out of {note.forwarded.name}.</span>
      );
  }
}
