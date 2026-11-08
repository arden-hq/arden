import { HandNoteHost, NoteCard, NoteContent } from "@/components/layout/FeedbackLayout";
import { Button } from "@/components/ui/Button";
import { ICON } from "@/lib/theme/icons";
import { sleep } from "@arden-hq/std/sleep";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence } from "motion/react";
import { useExitDeadline } from "@/lib/motion/presence";
import { EXIT_FAST } from "@/lib/motion/tokens";
import { handNoteBridge } from "@/lib/desktop/bridge";
import { ArdenMark } from "@/components/brand/ArdenMark";
import { NoteInput } from "@/components/ui/NoteField";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { useLatest } from "@/lib/react/useLatest";
import { useThemeEffect } from "@/hooks/useThemeEffect";
import { useCornerProfileEffect } from "@/hooks/useCornerProfileEffect";
import { cancelRun, getChatHistoryApi } from "@/api/chat";
import { archiveSessionApi, handCaptureApi, revertSessionApi } from "@/api/sessions";
import { captureOutcome, type CaptureForward } from "@/app/handNoteOutcome";
import { useStore } from "@/stores";
import { loadPrefs } from "@/stores/prefs";

type Capture = {
  captureId: string;
  image: { mediaType: "image/jpeg"; data: string };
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

function parseCapture(value: unknown): Capture | "permission" | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (record.kind === "permission-needed") return "permission";
  const image = record.image as Record<string, unknown> | undefined;
  if (
    record.kind !== "captured" ||
    typeof record.captureId !== "string" ||
    typeof image?.data !== "string" ||
    image.mediaType !== "image/jpeg"
  )
    return undefined;
  return {
    captureId: record.captureId,
    image: { mediaType: "image/jpeg", data: image.data },
    appName: typeof record.appName === "string" ? record.appName : ""
  };
}

export function HandNote() {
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

  useEffect(
    () =>
      bridge.onPresent((value) => {
        const capture = parseCapture(value);
        if (!capture) return;
        generation.current += 1;
        useStore.setState({ prefs: loadPrefs() });
        setText("");
        setHovered(false);
        if (capture === "permission") {
          setDeadline(undefined);
          setNote({ kind: "permission" });
          return;
        }
        setNote({ kind: "field", capture });
        setDeadline({ at: Date.now() + FIELD_MS, ms: FIELD_MS });
      }),
    [bridge]
  );

  useEffect(() => bridge.onCancel(() => close()), [bridge, close]);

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
        else if (routed.line !== null)
          setNote({
            kind: "answered",
            capture,
            sessionId: routed.session_id,
            line: routed.line,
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

  useEffect(() => {
    if (note.kind !== "field" || !deadline) return;
    const timer = setTimeout(
      () => void send(note.capture, text),
      Math.max(0, deadline.at - Date.now())
    );
    return () => clearTimeout(timer);
  }, [note, deadline, send, text]);

  // Keys into the field: the panel is key before Chromium's page is, so retry focus.
  useEffect(() => {
    if (note.kind !== "field") return;
    let raf = 0;
    let tries = 0;
    const attempt = () => {
      const el = inputRef.current;
      if (el) {
        window.focus();
        el.focus();
        if (document.hasFocus() && document.activeElement === el) return;
      }
      tries = tries + 1;
      if (tries < 60) raf = requestAnimationFrame(attempt);
    };
    raf = requestAnimationFrame(attempt);
    return () => cancelAnimationFrame(raf);
  }, [note.kind]);

  useEffect(() => {
    if (note.kind !== "looking") return;
    const { capture, sessionId } = note;
    const mine = generation.current;
    const started = Date.now();
    let stalledPolls = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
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
    const poll = async () => {
      if (mine !== generation.current) return;
      try {
        const history = await getChatHistoryApi({ sessionId, limit: 20 });
        const outcome = captureOutcome(history.messages, {
          runOpen: history.runtime.active_run !== null,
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
          return;
        }
        if (outcome.kind === "waiting") {
          stop("Arden asked before going on. Open the chat to answer.");
          return;
        }
        if (stalledPolls >= STALLED_POLLS) {
          stop("Arden couldn’t finish this one. Open the chat to see why.");
          return;
        }
      } catch {}
      if (Date.now() - started > POLL_LIMIT_MS) {
        stop("Arden is still on it. Open the chat to follow.");
        return;
      }
      timer = setTimeout(() => void poll(), POLL_MS);
    };
    timer = setTimeout(() => void poll(), POLL_MS);
    return () => clearTimeout(timer);
  }, [note]);

  useEffect(() => {
    if ((note.kind !== "answered" && note.kind !== "undone") || hovered) return;
    const timer = setTimeout(close, note.kind === "answered" ? ANSWER_SHOWN_MS : UNDONE_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [note.kind, hovered, close]);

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

  if (note.kind === "idle") return presence();

  if (note.kind === "permission")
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

  if (note.kind === "field")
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
                if (event.key === "Enter") void send(note.capture, text);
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

  const where = note.kind === "answered" && !note.stopped ? destination(note.forwarded) : undefined;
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
                      void send(note.capture, note.kind === "failed" ? note.message : "")
                    }
                  />
                </BlurSwap>
              </div>
            }
            actions={
              note.kind === "answered" && (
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
  note: Exclude<Note, { kind: "idle" } | { kind: "permission" } | { kind: "field" }>;
  onRetry: () => void;
}) {
  switch (note.kind) {
    case "sending":
    case "looking":
      return <span className="hand-note__looking">Looking</span>;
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
