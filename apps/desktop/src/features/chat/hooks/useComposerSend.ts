import { useRef, useState, type RefObject } from "react";
import { CHAT_MESSAGE_MAX_LENGTH, canDenyApprovalByReply } from "@arden-hq/protocol/chat";
import { attempt } from "@arden-hq/std/attempt";
import { useMutationState } from "@/hooks/useMutationState";
import { enqueueMessage } from "@/actions/queued-messages";
import { sendMessage } from "@/actions/send-message";
import { steerMessage } from "@/actions/steering";
import { parseBuiltinCommand, runBuiltinCommand } from "@/actions/builtins";
import { useStore } from "@/stores";
import {
  composerDraftKey,
  COMPOSER_DRAFT_MODE,
  selectAnswerSentFrom,
  selectComposerDraft,
  selectDraftAt,
  type DraftSettlement
} from "@/stores/composer-draft";
import { useQuestionStore } from "@/stores/questions";
import { QUEUE_CAP } from "@/stores/queue-cap";
import { readAttachments } from "@/features/chat/lib/composerAttachments";
import { withAttachedFiles } from "@/features/chat/lib/composerHelpers";

export const DELIVERY = { queue: "queue", steer: "steer" } as const;
export type Delivery = (typeof DELIVERY)[keyof typeof DELIVERY];

interface SendAnswer {
  readonly active: boolean;
  send: (text: string, settleDraft: DraftSettlement) => void;
}

export function useComposerSend({
  sessionId,
  answer,
  remember,
  flushDraft,
  mounted,
  inputRef
}: {
  sessionId: string | null;
  answer: SendAnswer;
  remember: (reason: string) => void;
  flushDraft: () => void;
  mounted: RefObject<boolean>;
  inputRef: RefObject<HTMLDivElement | null>;
}): {
  submit: (delivery?: Delivery) => void;
  attachFiles: (source: FileList | File[] | { text: string } | null) => Promise<void>;
  attachmentPendingCount: number;
  attachmentError: string | null;
} {
  const patchComposerDraft = useStore((s) => s.patchComposerDraft);
  const appendDraftImages = useStore((s) => s.appendDraftImages);
  const appendDraftFiles = useStore((s) => s.appendDraftFiles);
  const clearPendingImages = useStore((s) => s.clearPendingImages);
  const attachmentTasksRef = useRef(0);
  const attachmentFailedRef = useRef(false);
  const pendingSubmitRef = useRef<Delivery | null>(null);
  const [attachmentPendingCount, setAttachmentPendingCount] = useState(0);
  const { error: attachmentError, fail: setAttachmentError } = useMutationState();

  function submit(delivery: Delivery = DELIVERY.queue) {
    if (attachmentTasksRef.current > 0) {
      pendingSubmitRef.current = delivery;
      return;
    }
    flushDraft();
    const snapshot = useStore.getState();
    const draft = selectComposerDraft(snapshot);
    const canInterpretText =
      draft.mode === COMPOSER_DRAFT_MODE.message && snapshot.editingId === null;
    const { files, images, replyTo } = draft;
    const text = withAttachedFiles(draft.text, files);
    if (text.trim().length > CHAT_MESSAGE_MAX_LENGTH) {
      setAttachmentError("Message is too long. Shorten it or attach the text as a file.");
      return;
    }
    const attached = files.length > 0 || images.length > 0 || replyTo !== null;
    const sent = { images, sentFrom: selectAnswerSentFrom(snapshot, attached) };
    if (!text.trim() && images.length === 0) return;
    const key = composerDraftKey(snapshot.currentSessionId);
    if (answer.active) {
      if (!text.trim()) return;
      answer.send(
        text.trim(),
        snapshot.consumeComposerDraft(key, {
          mode: COMPOSER_DRAFT_MODE.message,
          text: "",
          files: []
        })
      );
      return;
    }
    const visibleApproval =
      snapshot.visibleApproval?.sessionId === snapshot.currentSessionId
        ? snapshot.visibleApproval
        : null;
    const approval = snapshot.pendingApprovals.find(
      (pending) =>
        pending.runId === visibleApproval?.runId && pending.toolId === visibleApproval?.toolId
    );
    const reason = draft.text.trim();
    if (
      canInterpretText &&
      visibleApproval &&
      (approval === undefined || canDenyApprovalByReply({ action: approval.action })) &&
      reason &&
      !parseBuiltinCommand(reason)
    ) {
      const settleDraft = snapshot.consumeComposerDraft(key, { text: "" });
      void steerMessage(reason, {
        approvalReply: { runId: visibleApproval.runId, toolId: visibleApproval.toolId }
      }).then((accepted) => {
        const answering = useQuestionStore.getState().answering;
        settleDraft(!accepted && answering?.sessionId !== snapshot.currentSessionId);
      });
      return;
    }
    const command = canInterpretText ? parseBuiltinCommand(text) : undefined;
    if (images.length === 0 && files.length === 0 && command) {
      void runBuiltinCommand(command.name, command.args);
      patchComposerDraft(key, { text: "", replyTo: null, files: [] });
      return;
    }
    const isRunning = snapshot.running;
    const isQueueFull = snapshot.queuedMessages.length >= QUEUE_CAP;
    if (isRunning && delivery === DELIVERY.queue && isQueueFull) return;
    patchComposerDraft(key, {
      mode: COMPOSER_DRAFT_MODE.message,
      text: "",
      replyTo: null,
      files: []
    });
    clearPendingImages();
    if (sent.sentFrom === undefined) remember(reason);
    if (snapshot.editingId) {
      void sendMessage(text, { images, editDraft: draft });
      return;
    }
    if (isRunning) {
      void (delivery === DELIVERY.steer || replyTo !== null
        ? steerMessage(text, { ...sent, ...(replyTo === null ? {} : { replyTo }) })
        : enqueueMessage(text, sent));
      inputRef.current?.focus({ preventScroll: true });
    } else {
      void sendMessage(text, {
        ...sent,
        ...(replyTo === null ? {} : { replyTo })
      });
    }
  }

  async function attachFiles(source: FileList | File[] | { text: string } | null) {
    if (!source) return;
    const pasted = "text" in source ? source : undefined;
    const files = "text" in source ? [source] : Array.from(source);
    if (files.length === 0) return;
    if (attachmentTasksRef.current === 0) {
      attachmentFailedRef.current = false;
      setAttachmentError(null);
    }
    attachmentTasksRef.current += 1;
    setAttachmentPendingCount(attachmentTasksRef.current);
    const apply = (read: Awaited<ReturnType<typeof readAttachments>>) => {
      const key = composerDraftKey(sessionId);
      if (read.images.length > 0) appendDraftImages(key, read.images);
      if (read.files.length > 0) appendDraftFiles(key, read.files);
      if (read.failure !== undefined && pasted !== undefined) {
        if (mounted.current) flushDraft();
        const current = selectDraftAt(useStore.getState(), key);
        patchComposerDraft(key, { text: current ? `${current}\n\n${pasted.text}` : pasted.text });
      }
      if (!mounted.current) return;
      if (read.failure !== undefined) {
        attachmentFailedRef.current = true;
        pendingSubmitRef.current = null;
        setAttachmentError(read.failure);
      }
    };
    const settle = () => {
      attachmentTasksRef.current -= 1;
      if (mounted.current) setAttachmentPendingCount(attachmentTasksRef.current);
      if (mounted.current && attachmentTasksRef.current === 0 && !attachmentFailedRef.current) {
        const pendingDelivery = pendingSubmitRef.current;
        pendingSubmitRef.current = null;
        if (pendingDelivery)
          queueMicrotask(() => {
            if (mounted.current && useStore.getState().currentSessionId === sessionId)
              submit(pendingDelivery);
          });
      }
    };
    await attempt(() => readAttachments(files))
      .then(apply)
      .finally(settle);
  }

  return { submit, attachFiles, attachmentPendingCount, attachmentError };
}
