import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { attempt } from "@arden-hq/std/attempt";
import { readStored, writeStored } from "@/lib/data/storage";
import { useShortcut } from "@/lib/shell/shortcutLayer";
import { feedbackBridge } from "@/lib/desktop/bridge";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import { useExitDeadline, usePresenceInert } from "@/lib/motion/presence";
import { Button } from "@/components/ui/Button";
import { InlineError } from "@/components/ui/InlineError";
import { Collapse } from "@/components/ui/Collapse";
import { CardFoot, CardHead } from "@/components/ui/CardParts";
import { AttachedImageThumb } from "@/components/ui/AttachedImageThumb";
import { NoteTextarea } from "@/components/ui/NoteField";
import { Input } from "@/components/ui/Input";
import { PopoverPanel } from "@/components/ui/PopoverPanel";
import { Reveal } from "@/components/ui/Reveal";
import { ArrowLeft, Check, Edit3, Image, X } from "@/components/icons";
import { useHasBlockingOverlay, OverlayLayerScope, useOverlayLayer } from "@/lib/dom/overlayStack";
import {
  ROUTE_FADE_TRANSITION,
  CONTENT_SWAP_VARIANTS,
  MOTION,
  POPOVER_ENTER_TRANSITION,
  POSE_PORTALED_POPOVER_IN,
  POSE_PORTALED_POPOVER_VISIBLE
} from "@/lib/motion/tokens";
import { prepareCapture, settledScreen } from "./capture";
import { FeedbackCanvas } from "./FeedbackCanvas";
import { ScreenshotEditor } from "./ScreenshotEditor";
import {
  MAX_CAPTURES,
  MAX_NOTES,
  compileFeedback,
  emptyFeedbackDraft,
  feedbackDraftSchema,
  hasSomethingToSend,
  type FeedbackDraft,
  type Region
} from "./model";
import "./feedback.css";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { ICON } from "@/lib/theme/icons";
import { FeedbackBody } from "@/components/layout/FeedbackLayout";

const draftKey = "arden.feedback.draft.v3";
type Phase = "closed" | "capturing" | "review" | "editing" | "sent" | "queued";
type Operation =
  | { kind: "idle" }
  | { kind: "busy"; label: string }
  | { kind: "error"; message: string };

const FEEDBACK_SWAP_VARIANTS = {
  enter: CONTENT_SWAP_VARIANTS.enter,
  center: { ...CONTENT_SWAP_VARIANTS.center, transition: ROUTE_FADE_TRANSITION },
  exit: (direction: number) => ({
    ...CONTENT_SWAP_VARIANTS.exit(direction),
    transition: ROUTE_FADE_TRANSITION
  })
};

function SwapBranch({
  as = "div",
  className,
  children,
  onSubmit
}: {
  as?: "div" | "form";
  className?: string;
  children: ReactNode;
  onSubmit?: (event: React.FormEvent) => void;
}): React.JSX.Element {
  const presence = usePresenceInert();
  const reducedMotion = useReducedMotionConfig();
  const Element = as === "form" ? motion.form : motion.div;
  return (
    <Element
      className={className}
      {...presence}
      custom={1}
      {...(reducedMotion
        ? { transition: { duration: MOTION.reduced } }
        : { variants: FEEDBACK_SWAP_VARIANTS })}
      initial={reducedMotion ? { opacity: 0 } : "enter"}
      animate={reducedMotion ? { opacity: 1 } : "center"}
      exit={reducedMotion ? { opacity: 0, transition: { duration: MOTION.reduced } } : "exit"}
      {...(onSubmit === undefined ? {} : { onSubmit })}
    >
      {children}
    </Element>
  );
}

export function FeedbackPanel(): React.JSX.Element | null {
  const [phase, setPhase] = useState<Phase>("closed");
  const [draft, setDraft] = useState<FeedbackDraft>(() => {
    return (
      readStored(draftKey, (raw) => {
        const result = feedbackDraftSchema.safeParse(raw);
        return result.success ? result.data : undefined;
      }) ?? emptyFeedbackDraft()
    );
  });
  const [operation, setOperation] = useState<Operation>({ kind: "idle" });
  const [saved, setSaved] = useState(true);
  const [capture, setCapture] = useState(0);
  const [note, setNote] = useState<number>();
  const [replyOpen, setReplyOpen] = useState(Boolean(draft.email));
  const panel = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const message = useRef<HTMLTextAreaElement>(null);
  const emailField = useRef<HTMLInputElement>(null);
  const replyWasOpen = useRef(replyOpen);
  const opener = useRef<HTMLElement | undefined>(undefined);
  const busyCapture = useRef(false);
  const submission = useRef<string | undefined>(undefined);
  useEffect(
    () => () => {
      submission.current = undefined;
    },
    []
  );
  const bridge = feedbackBridge();
  const latest = useRef(draft);
  useLayoutEffect(() => {
    latest.current = draft;
  });
  const reducedMotion = useReducedMotionConfig();
  const nested = useHasBlockingOverlay();
  const image = draft.captures[capture];
  const [shown, setShown] = useState<Phase>(phase);
  if (shown !== phase && phase !== "sent" && phase !== "queued") setShown(phase);
  const bodyExit = useExitDeadline(phase, shown !== phase, ROUTE_FADE_TRANSITION.duration, () =>
    setShown(phase)
  );
  const close = useCallback(() => {
    submission.current = undefined;
    setPhase("closed");
    setNote(undefined);
    setCapture(0);
    setReplyOpen(false);
    setOperation({ kind: "idle" });
    setDraft(emptyFeedbackDraft());
    opener.current?.focus();
  }, []);
  const escape = useCallback(() => {
    if (phase === "editing") setPhase("review");
    else if (note !== undefined) setNote(undefined);
    else close();
  }, [close, note, phase]);
  const overlayLayer = useOverlayLayer(panel, phase !== "closed" && phase !== "capturing", escape, {
    blocksInput: false
  });
  useEffect(() => {
    const written = writeStored(draftKey, draft);
    // oxlint-disable-next-line react-hooks-js/set-state-in-effect -- writes browser storage, then records whether it worked
    setSaved(written);
  }, [draft]);
  const takeCapture = useCallback(async () => {
    if (!bridge || busyCapture.current) return;
    busyCapture.current = true;
    setPhase("capturing");
    await attempt(() => settledScreen())
      .then(() =>
        bridge.capture({
          x: 0,
          y: 0,
          width: window.innerWidth,
          height: window.innerHeight
        })
      )
      .then(prepareCapture)
      .then((picture) => {
        if (latest.current.captures.length < MAX_CAPTURES) {
          setCapture(latest.current.captures.length);
          setDraft((value) => ({
            ...value,
            captures: [...value.captures, picture].slice(0, MAX_CAPTURES)
          }));
        }
        setNote(undefined);
        setOperation({ kind: "idle" });
      })
      .catch(() => {
        setOperation({
          kind: "error",
          message: "Couldn’t capture the screen. You can still write a message."
        });
      })
      .finally(() => {
        busyCapture.current = false;
        setPhase("review");
      });
  }, [bridge]);
  useEffect(() => {
    function open(): void {
      opener.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
      setPhase("review");
      setNote(undefined);
      if (bridge)
        void bridge
          .list()
          .then((receipts) =>
            Promise.all(
              receipts
                .filter((receipt) => receipt.status === "pending")
                .map((receipt) => bridge.retry(receipt.id))
            )
          )
          .catch(() => {});
      if (latest.current.captures.length === 0 && bridge) void takeCapture();
      else setCapture((value) => Math.min(value, Math.max(0, latest.current.captures.length - 1)));
    }
    window.addEventListener("arden:feedback", open);
    return () => window.removeEventListener("arden:feedback", open);
  }, [bridge, takeCapture]);
  useEffect(() => {
    if (phase === "review" && !image && note === undefined) message.current?.focus();
  }, [phase, image, note]);
  useEffect(() => {
    if (replyOpen && !replyWasOpen.current) emailField.current?.focus();
    replyWasOpen.current = replyOpen;
  }, [replyOpen]);
  function change(patch: Partial<FeedbackDraft>): void {
    setDraft((value) => ({ ...value, ...patch }));
  }
  function activate(index: number | undefined): void {
    const keep = latest.current.notes.map((item, i) => Boolean(item.comment.trim()) || i === index);
    if (keep.every(Boolean)) {
      setNote(index);
      return;
    }
    setDraft((value) => ({ ...value, notes: value.notes.filter((_, i) => keep[i]) }));
    setNote(index === undefined ? undefined : keep.slice(0, index).filter(Boolean).length);
  }
  function addNote(region: Region): void {
    const kept = draft.notes.filter((item) => item.comment.trim());
    setDraft((value) => ({ ...value, notes: [...kept, { capture, region, comment: "" }] }));
    setNote(kept.length);
  }
  function editNote(index: number, patch: Partial<FeedbackDraft["notes"][number]>): void {
    setDraft((value) => ({
      ...value,
      notes: value.notes.map((item, i) => (i === index ? { ...item, ...patch } : item))
    }));
  }
  function removeNote(index: number): void {
    setDraft((value) => ({ ...value, notes: value.notes.filter((_, i) => i !== index) }));
    setNote(undefined);
  }
  function replaceCapture(index: number, next: string | undefined, keepMarks: boolean): void {
    const previous = draft.captures[index];
    if (previous === undefined) return;
    setDraft((value) => ({
      ...value,
      captures: value.captures.flatMap((item, i) =>
        next === undefined && i === index
          ? []
          : [item === previous && next !== undefined ? next : item]
      ),
      notes: value.notes.flatMap((item) => {
        if (item.capture === index) return next === undefined || !keepMarks ? [] : [item];
        return [
          {
            ...item,
            capture: next === undefined && item.capture > index ? item.capture - 1 : item.capture
          }
        ];
      })
    }));
    setNote(undefined);
    if (next === undefined) {
      setCapture((value) => Math.max(0, Math.min(value, draft.captures.length - 2)));
      setPhase("review");
    }
  }
  const sendable = hasSomethingToSend(draft) && compileFeedback(draft).comment.length <= 4000;
  const send = useCallback(async () => {
    if (!bridge || submission.current) return;
    const report = compileFeedback(latest.current);
    submission.current = report.id;
    setOperation({ kind: "busy", label: "Sending…" });
    await attempt(() => bridge.submit(report))
      .then((receipt) => {
        if (submission.current !== report.id) return;
        setDraft(emptyFeedbackDraft());
        setCapture(0);
        setNote(undefined);
        setReplyOpen(false);
        setPhase(receipt.status === "sent" ? "sent" : "queued");
        setOperation({ kind: "idle" });
      })
      .catch((error: unknown) => {
        const reason = reportActionFailure("send feedback", error);
        if (submission.current === report.id)
          setOperation({ kind: "error", message: `Couldn’t send your feedback. ${reason}` });
      })
      .finally(() => {
        if (submission.current === report.id) submission.current = undefined;
      });
  }, [bridge]);
  useShortcut(
    "sendFeedback",
    (event) => {
      if (!sendable || operation.kind === "busy") return false;
      event.preventDefault();
      void send();
      return true;
    },
    phase === "review"
  );
  if (phase === "closed" || phase === "capturing") return null;
  const busy = operation.kind === "busy";
  const composing = phase === "review" || phase === "editing";
  let placeholder = "Write your feedback…";
  if (draft.notes.length) placeholder = "Anything else?";
  else if (image) placeholder = "Write your feedback, or click the screen to mark a spot";
  return createPortal(
    <>
      {shown === "review" && image && (
        <FeedbackCanvas
          image={image}
          capture={capture}
          notes={draft.notes}
          active={note}
          disabled={busy}
          canAdd={draft.notes.length < MAX_NOTES}
          onCreate={addNote}
          onActivate={activate}
          onRegion={(index, region) => editNote(index, { region })}
          onComment={(index, comment) => editNote(index, { comment })}
          onRemove={removeNote}
        />
      )}
      <OverlayLayerScope layer={overlayLayer}>
        <PopoverPanel
          ref={panel}
          className="surface-panel surface-popover feedback-panel scroll-frame"
          data-phase={shown}
          data-overlay-depth={nested ? "nested" : "page"}
          data-feedback-ui
          role="dialog"
          aria-label="Feedback"
          aria-modal="false"
          initial={reducedMotion ? false : POSE_PORTALED_POPOVER_IN}
          animate={POSE_PORTALED_POPOVER_VISIBLE}
          transition={POPOVER_ENTER_TRANSITION}
        >
          <FeedbackBody ref={body} compact={shown === "sent" || shown === "queued"}>
            {shown !== "sent" && shown !== "queued" && (
              <CardHead
                title={
                  <h2 className="feedback-panel__title chat-card-title">
                    {shown === "editing" && (
                      <Button
                        iconOnly
                        size="xs"
                        aria-label="Back to feedback"
                        onClick={() => setPhase("review")}
                      >
                        <ArrowLeft size={ICON.SM} />
                      </Button>
                    )}
                    {shown === "editing" ? "Screenshot" : "Feedback"}
                  </h2>
                }
                trail={
                  <Button iconOnly size="xs" aria-label="Close feedback" onClick={close}>
                    <X size={ICON.SM} />
                  </Button>
                }
              />
            )}
            {/* The body carries one reading at a time: the composer, the editor, or
            the confirmation. Each waits for the last to leave, and the panel is
            already open when they trade, so nothing animates on the first paint. */}
            <AnimatePresence
              mode="wait"
              initial={false}
              custom={1}
              key={bodyExit.generation}
              onExitComplete={bodyExit.onExitComplete}
            >
              {(phase === "sent" || phase === "queued") && (
                <Reveal key="success" className="feedback-success">
                  <Check size={ICON.SM} />
                  <p role="status">
                    {phase === "sent"
                      ? "Thanks, it’s with us."
                      : "Saved — we’ll send it when you’re online."}
                  </p>
                  <Button size="sm" variant="ghost" onClick={() => void takeCapture()}>
                    Leave another
                  </Button>
                  <Button iconOnly size="xs" aria-label="Close feedback" onClick={close}>
                    <X size={ICON.SM} />
                  </Button>
                </Reveal>
              )}
              {phase === "editing" && image && (
                <SwapBranch key="editing">
                  <ScreenshotEditor
                    image={image}
                    onCrop={(next) => replaceCapture(capture, next, false)}
                    onRedact={(next) => replaceCapture(capture, next, true)}
                    onDone={() => setPhase("review")}
                  />
                </SwapBranch>
              )}
              {phase !== "sent" && phase !== "queued" && phase !== "editing" && (
                <SwapBranch
                  key="review"
                  as="form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!busy && sendable) void send();
                  }}
                >
                  {draft.captures.length > 0 && (
                    <div className="feedback-shots" role="group" aria-label="Screenshots">
                      {draft.captures.map((shot, index) => (
                        <AttachedImageThumb
                          key={index}
                          src={shot}
                          alt={`Screenshot ${index + 1}`}
                          removeLabel={`Remove screenshot ${index + 1}`}
                          disabled={busy}
                          selected={draft.captures.length > 1 && index === capture}
                          onSelect={() => {
                            setCapture(index);
                            setNote(undefined);
                          }}
                          onRemove={() => replaceCapture(index, undefined, false)}
                        />
                      ))}
                    </div>
                  )}
                  <fieldset disabled={busy}>
                    {/* The reply row is a disclosure: the composer under it stays put
                while the field wipes in. */}
                    <Collapse open={replyOpen}>
                      <label className="feedback-reply">
                        <span>Your email, if you want a reply</span>
                        <Input
                          ref={emailField}
                          disabled={busy}
                          type="email"
                          maxLength={254}
                          placeholder="you@example.com"
                          value={draft.email}
                          onChange={(event) => change({ email: event.target.value })}
                        />
                      </label>
                    </Collapse>
                    <NoteTextarea
                      disabled={busy}
                      ref={message}
                      aria-label="Your feedback"
                      placeholder={placeholder}
                      rows={2}
                      maxLength={4000}
                      value={draft.comment}
                      onChange={(event) => change({ comment: event.target.value })}
                    />
                  </fieldset>
                  <CardFoot
                    className="feedback-tools"
                    end={
                      <Button
                        type="submit"
                        variant="primary"
                        size="sm"
                        disabled={busy || !bridge || !sendable}
                      >
                        {busy ? operation.label : "Send"}
                      </Button>
                    }
                  >
                    <Button
                      iconOnly
                      size="xs"
                      aria-label={
                        draft.captures.length ? "Take another screenshot" : "Take a screenshot"
                      }
                      disabled={busy || !bridge || draft.captures.length >= MAX_CAPTURES}
                      onClick={() => void takeCapture()}
                    >
                      <Image size={ICON.SM} />
                    </Button>
                    {image && (
                      <Button
                        iconOnly
                        size="xs"
                        aria-label="Edit screenshot"
                        disabled={busy}
                        onClick={() => {
                          setNote(undefined);
                          setPhase("editing");
                        }}
                      >
                        <Edit3 size={ICON.SM} />
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      active={replyOpen}
                      disabled={busy}
                      onClick={() => setReplyOpen(!replyOpen)}
                    >
                      {draft.email.trim() || "Add email"}
                    </Button>
                  </CardFoot>
                </SwapBranch>
              )}
            </AnimatePresence>
            {shown === "review" && image && draft.notes.length >= MAX_NOTES && (
              <InlineError tone="muted">
                That’s the {MAX_NOTES} comments one report carries
              </InlineError>
            )}
            {composing && !saved && (
              <InlineError>Draft storage is full. Keep this open until you send.</InlineError>
            )}
            {composing && !bridge && (
              <InlineError tone="muted">Restart Arden to send feedback.</InlineError>
            )}
            {operation.kind === "error" && <InlineError>{operation.message}</InlineError>}
          </FeedbackBody>
        </PopoverPanel>
      </OverlayLayerScope>
    </>,
    document.body
  );
}
