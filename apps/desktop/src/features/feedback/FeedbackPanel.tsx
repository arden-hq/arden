import type { ValueTable } from "@/lib/valueTable";
import { useCallback, useRef, useState } from "react";
import { useMirror } from "@/lib/react/useMirror";
import { useLatest } from "@/lib/react/useLatest";
import { attempt } from "@arden-hq/std/attempt";
import { readStored, writeStored } from "@/lib/data/storage";
import { useShortcut } from "@/lib/shell/shortcutLayer";
import { feedbackBridge } from "@/lib/desktop/bridge";
import { Portal } from "@/components/ui/Portal";
import { AnimatePresence, useReducedMotionConfig } from "motion/react";
import { useExitDeadline } from "@/lib/motion/presence";
import { Button } from "@/components/ui/Button";
import { InlineError } from "@/components/ui/InlineError";
import { CardHead } from "@/components/ui/CardParts";
import { PopoverPanel } from "@/components/ui/PopoverPanel";
import { Reveal } from "@/components/ui/Reveal";
import { ArrowLeft, Check, X } from "@/components/icons";
import { useHasBlockingOverlay, OverlayLayerScope, useOverlayLayer } from "@/lib/dom/overlayStack";
import {
  ROUTE_FADE_TRANSITION,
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
import "@/features/feedback/feedback.css";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { ICON } from "@/lib/theme/icons";
import { FeedbackBody } from "@/components/layout/FeedbackLayout";
import { useEventListener } from "@/lib/react/useEventListener";
import { useOnMount } from "@/lib/react/useOnMount";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { SwapBranch } from "./FeedbackSwap";
import { FeedbackReviewForm } from "./FeedbackReviewForm";
import { FEEDBACK_RECEIPT_STATUS } from "@/features/feedback/model";

const draftKey = "arden.feedback.draft.v3";
const PHASE = {
  closed: "closed",
  capturing: "capturing",
  review: "review",
  editing: "editing",
  sent: "sent",
  queued: "queued"
} as const;
type Phase = (typeof PHASE)[keyof typeof PHASE];
type Operation =
  | { kind: "idle" }
  | { kind: "busy"; label: string }
  | { kind: "error"; message: string };

const OPERATION_KIND: ValueTable<Operation["kind"]> = {
  error: "error",
  busy: "busy",
  idle: "idle"
};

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
  const replyOpenedWithDraft = useRef(replyOpen);
  const opener = useRef<HTMLElement | undefined>(undefined);
  const busyCapture = useRef(false);
  const submission = useRef<string | undefined>(undefined);
  useOnMount(() => () => {
    submission.current = undefined;
  });
  const bridge = feedbackBridge();
  const draftRef = useLatest(draft);
  const reducedMotion = useReducedMotionConfig();
  const nested = useHasBlockingOverlay();
  const image = draft.captures[capture];
  const [shown, setShown] = useState<Phase>(phase);
  if (shown !== phase && phase !== PHASE.sent && phase !== PHASE.queued) setShown(phase);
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
    if (phase === PHASE.editing) setPhase("review");
    else if (note !== undefined) setNote(undefined);
    else close();
  }, [close, note, phase]);
  const overlayLayer = useOverlayLayer(
    panel,
    phase !== PHASE.closed && phase !== PHASE.capturing,
    escape,
    {
      blocksInput: false
    }
  );
  useMirror(draft, (next) => setSaved(writeStored(draftKey, next)));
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
        if (draftRef.current.captures.length < MAX_CAPTURES) {
          setCapture(draftRef.current.captures.length);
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
  }, [bridge, draftRef]);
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
              .filter((receipt) => receipt.status === FEEDBACK_RECEIPT_STATUS.pending)
              .map((receipt) => bridge.retry(receipt.id))
          )
        )
        .catch(() => {});
    if (draft.captures.length === 0 && bridge) void takeCapture();
    else setCapture((value) => Math.min(value, Math.max(0, draft.captures.length - 1)));
  }
  useEventListener(window, "arden:feedback", open);
  useFocusWhen(phase === PHASE.review && !image && note === undefined, () =>
    message.current?.focus()
  );
  useFocusWhen(replyOpen, () => {
    if (replyOpenedWithDraft.current) replyOpenedWithDraft.current = false;
    else emailField.current?.focus();
  });
  function change(patch: Partial<FeedbackDraft>): void {
    setDraft((value) => ({ ...value, ...patch }));
  }
  function activate(index: number | undefined): void {
    const keep = draft.notes.map((item, i) => Boolean(item.comment.trim()) || i === index);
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
    const report = compileFeedback(draftRef.current);
    submission.current = report.id;
    setOperation({ kind: "busy", label: "Sending…" });
    await attempt(() => bridge.submit(report))
      .then((receipt) => {
        if (submission.current !== report.id) return;
        setDraft(emptyFeedbackDraft());
        setCapture(0);
        setNote(undefined);
        setReplyOpen(false);
        setPhase(receipt.status === FEEDBACK_RECEIPT_STATUS.sent ? "sent" : "queued");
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
  }, [bridge, draftRef]);
  useShortcut(
    "sendFeedback",
    (event) => {
      if (!sendable || operation.kind === OPERATION_KIND.busy) return false;
      event.preventDefault();
      void send();
      return true;
    },
    phase === PHASE.review
  );
  if (phase === PHASE.closed || phase === PHASE.capturing) return null;
  const busy = operation.kind === OPERATION_KIND.busy;
  const composing = phase === PHASE.review || phase === PHASE.editing;
  let placeholder = "Write your feedback…";
  if (draft.notes.length) placeholder = "Anything else?";
  else if (image) placeholder = "Write your feedback, or click the screen to mark a spot";
  return (
    <Portal>
      {shown === PHASE.review && image && (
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
          dialog
          aria-label="Feedback"
          initial={reducedMotion ? false : POSE_PORTALED_POPOVER_IN}
          animate={POSE_PORTALED_POPOVER_VISIBLE}
          transition={POPOVER_ENTER_TRANSITION}
        >
          <FeedbackBody ref={body} compact={shown === PHASE.sent || shown === PHASE.queued}>
            {shown !== PHASE.sent && shown !== PHASE.queued && (
              <CardHead
                title={
                  <h2 className="feedback-panel__title chat-card-title">
                    {shown === PHASE.editing && (
                      <Button
                        iconOnly
                        size="xs"
                        aria-label="Back to feedback"
                        onClick={() => setPhase("review")}
                      >
                        <ArrowLeft size={ICON.SM} />
                      </Button>
                    )}
                    {shown === PHASE.editing ? "Screenshot" : "Feedback"}
                  </h2>
                }
                trail={
                  <Button iconOnly size="xs" aria-label="Close feedback" onClick={close}>
                    <X size={ICON.SM} />
                  </Button>
                }
              />
            )}
            <AnimatePresence
              mode="wait"
              initial={false}
              custom={1}
              key={bodyExit.generation}
              onExitComplete={bodyExit.onExitComplete}
            >
              {(phase === PHASE.sent || phase === PHASE.queued) && (
                <Reveal key="success" className="feedback-success">
                  <Check size={ICON.SM} />
                  <p role="status">
                    {phase === PHASE.sent
                      ? "Thanks, it’s with us."
                      : "Saved. We’ll send it when you’re online."}
                  </p>
                  <Button size="sm" variant="ghost" onClick={() => void takeCapture()}>
                    Leave another
                  </Button>
                  <Button iconOnly size="xs" aria-label="Close feedback" onClick={close}>
                    <X size={ICON.SM} />
                  </Button>
                </Reveal>
              )}
              {phase === PHASE.editing && image && (
                <SwapBranch key="editing">
                  <ScreenshotEditor
                    image={image}
                    onCrop={(next) => replaceCapture(capture, next, false)}
                    onRedact={(next) => replaceCapture(capture, next, true)}
                    onDone={() => setPhase("review")}
                  />
                </SwapBranch>
              )}
              {phase !== PHASE.sent && phase !== PHASE.queued && phase !== PHASE.editing && (
                <SwapBranch
                  key="review"
                  form
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!busy && sendable) void send();
                  }}
                >
                  <FeedbackReviewForm
                    draft={draft}
                    capture={capture}
                    image={image}
                    busy={busy}
                    bridgeReady={Boolean(bridge)}
                    sendable={sendable}
                    placeholder={placeholder}
                    replyOpen={replyOpen}
                    setReplyOpen={setReplyOpen}
                    emailField={emailField}
                    message={message}
                    busyLabel={operation.kind === OPERATION_KIND.busy ? operation.label : undefined}
                    change={change}
                    selectCapture={(index) => {
                      setCapture(index);
                      setNote(undefined);
                    }}
                    removeCapture={(index) => replaceCapture(index, undefined, false)}
                    takeCapture={() => void takeCapture()}
                    editCapture={() => {
                      setNote(undefined);
                      setPhase("editing");
                    }}
                  />
                </SwapBranch>
              )}
            </AnimatePresence>
            {shown === PHASE.review && image && draft.notes.length >= MAX_NOTES && (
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
            {operation.kind === OPERATION_KIND.error && (
              <InlineError>{operation.message}</InlineError>
            )}
          </FeedbackBody>
        </PopoverPanel>
      </OverlayLayerScope>
    </Portal>
  );
}
