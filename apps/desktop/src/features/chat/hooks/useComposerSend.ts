import { useRef, useState, type RefObject } from "react";
import { CHAT_MESSAGE_MAX_LENGTH, canDenyApprovalByReply } from "@arden-hq/protocol/chat";
import { attempt } from "@arden-hq/std/attempt";
import { useMutationState } from "@/hooks/useMutationState";
import { enqueueMessage } from "@/actions/queued-messages";
import { sendMessage } from "@/actions/send-message";
import { departComposer } from "@/features/chat/lib/sendMotion";
import { steerMessage } from "@/actions/steering";
import { showNotice } from "@/lib/toast/toast";
import { flushMailEdits } from "@/domain/approval/mailBuffer";
import { denyApprovalByReply } from "@/actions/approvals";
import { parseBuiltinCommand, runBuiltinCommand } from "@/actions/builtins";
import { useStore } from "@/stores";
import {
  composerDraftKey,
  selectAnswerSentFrom,
  selectComposerDraft,
  selectDraftAt,
  type DraftSettlement
} from "@/stores/composer-draft";
import { useQuestionStore } from "@/stores/questions";
import { QUEUE_CAP } from "@/stores/queue-cap";
import { readAttachments } from "@/features/chat/lib/composerAttachments";
import { withAttachedFiles } from "@/features/chat/lib/composerHelpers";

export type Delivery = "queue" | "steer";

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
  const tasksBySessionRef = useRef(new Map<string | null, { tasks: number; failed: boolean }>());
  const pendingSubmitRef = useRef<{ sessionId: string | null; delivery: Delivery } | null>(null);
  const [pendingBySession, setPendingBySession] = useState<ReadonlyMap<string | null, number>>(
    () => new Map()
  );
  const attachmentPendingCount = pendingBySession.get(sessionId) ?? 0;
  const { error: attachmentError, fail: setAttachmentError } = useMutationState();

  function setSessionPending(targetSessionId: string | null, count: number) {
    setPendingBySession((prev) => {
      const current = prev.get(targetSessionId) ?? 0;
      if (current === count) return prev;
      const next = new Map(prev);
      if (count <= 0) next.delete(targetSessionId);
      else next.set(targetSessionId, count);
      return next;
    });
  }

  function submit(delivery: Delivery = "queue") {
    const activeTasks = tasksBySessionRef.current.get(sessionId)?.tasks ?? 0;
    if (activeTasks > 0) {
      pendingSubmitRef.current = { sessionId, delivery };
      return;
    }
    flushDraft();
    const snapshot = useStore.getState();
    const draft = selectComposerDraft(snapshot);
    const canInterpretText = draft.mode === "message" && snapshot.editingId === null;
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
          mode: "message",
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
      void denyApprovalByReply(reason, {
        runId: visibleApproval.runId,
        toolId: visibleApproval.toolId,
        askedAt: visibleApproval.askedAt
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
    const deliver = () => {
      const current = useStore.getState();
      const isRunning = current.running;
      const isQueueFull = current.queuedMessages.length >= QUEUE_CAP;
      if (isRunning && delivery === "queue" && isQueueFull) return;
      const lands = !isRunning || delivery === "steer" || replyTo !== null;
      const clientId = lands ? crypto.randomUUID() : undefined;
      departComposer(inputRef.current, clientId);
      patchComposerDraft(key, {
        mode: "message",
        text: "",
        replyTo: null,
        files: [],
        images: []
      });
      if (sent.sentFrom === undefined) remember(reason);
      if (snapshot.editingId) {
        void sendMessage(text, { images, editDraft: draft, clientId });
        return;
      }
      if (isRunning) {
        void (delivery === "steer" || replyTo !== null
          ? steerMessage(text, { ...sent, clientId, ...(replyTo === null ? {} : { replyTo }) })
          : enqueueMessage(text, sent));
        inputRef.current?.focus({ preventScroll: true });
      } else {
        void sendMessage(text, {
          ...sent,
          clientId,
          ...(replyTo === null ? {} : { replyTo })
        });
      }
    };
    const saving = flushMailEdits(snapshot.currentSessionId);
    if (!saving) return deliver();
    void saving.then((saved) => {
      if (!mounted.current) return;
      const current = useStore.getState();
      if (
        current.currentSessionId !== snapshot.currentSessionId ||
        current.editingId !== snapshot.editingId ||
        current.visibleApproval !== snapshot.visibleApproval ||
        selectComposerDraft(current) !== draft
      )
        return;
      if (!saved) {
        showNotice(
          {
            title: "Chat message paused",
            detail: "Review the unsaved email edits or minimize the draft to continue chatting."
          },
          "pending-mail-edit"
        );
        return;
      }
      deliver();
    });
  }

  async function attachFiles(source: FileList | File[] | { text: string } | null) {
    if (!source) return;
    const pasted = "text" in source ? source : undefined;
    const files = "text" in source ? [source] : Array.from(source);
    if (files.length === 0) return;
    const originSessionId = sessionId;
    const entry = tasksBySessionRef.current.get(originSessionId) ?? { tasks: 0, failed: false };
    if (entry.tasks === 0) {
      entry.failed = false;
      setAttachmentError(null);
    }
    entry.tasks += 1;
    tasksBySessionRef.current.set(originSessionId, entry);
    setSessionPending(originSessionId, entry.tasks);
    const apply = (read: Awaited<ReturnType<typeof readAttachments>>) => {
      const key = composerDraftKey(originSessionId);
      if (read.images.length > 0) appendDraftImages(key, read.images);
      if (read.files.length > 0) appendDraftFiles(key, read.files);
      if (read.failure !== undefined && pasted !== undefined) {
        if (mounted.current && useStore.getState().currentSessionId === originSessionId) {
          flushDraft();
        }
        const current = selectDraftAt(useStore.getState(), key);
        patchComposerDraft(key, { text: current ? `${current}\n\n${pasted.text}` : pasted.text });
      }
      if (!mounted.current) return;
      if (read.failure !== undefined) {
        entry.failed = true;
        if (pendingSubmitRef.current?.sessionId === originSessionId) {
          pendingSubmitRef.current = null;
        }
        if (useStore.getState().currentSessionId === originSessionId) {
          setAttachmentError(read.failure);
        }
      }
    };
    const settle = () => {
      entry.tasks -= 1;
      if (entry.tasks <= 0) tasksBySessionRef.current.delete(originSessionId);
      if (mounted.current) setSessionPending(originSessionId, entry.tasks);
      if (mounted.current && entry.tasks === 0 && !entry.failed) {
        const pending = pendingSubmitRef.current;
        if (pending && pending.sessionId === originSessionId) {
          pendingSubmitRef.current = null;
          queueMicrotask(() => {
            if (mounted.current && useStore.getState().currentSessionId === originSessionId)
              submit(pending.delivery);
          });
        }
      }
    };
    await attempt(() => readAttachments(files))
      .then(apply)
      .finally(settle);
  }

  return { submit, attachFiles, attachmentPendingCount, attachmentError };
}
