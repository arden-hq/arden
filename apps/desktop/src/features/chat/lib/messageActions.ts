import type { ValueTable } from "@/lib/valueTable";
import { afterFrames } from "@/lib/dom/schedule";
import { UI_ROLE } from "@/stores/message-types";
import { quoteInReply } from "@/features/chat/lib/replyQuotes";
import { useStore } from "@/stores";
import type { QueuedMessage } from "@/stores/queue-types";
import type { State } from "@/stores/types";
import { placeCaretAtEnd } from "@/lib/dom/caret";
import { draftOfMessage } from "@/features/chat/lib/composerHelpers";
import {
  COMPOSER_DRAFT_MODE,
  composerDraftKey,
  selectPendingFiles,
  selectPendingImages
} from "@/stores/composer-draft";
import { editStopsRun } from "@/actions/send-message";
import { isWaitingQueuedMessage } from "@/features/chat/lib/queue";

export function editMessage(id: string): void {
  const message = useStore.getState().messages.get(id);
  if (!message) return;
  useStore.getState().setEditingId(id);
  useStore.getState().setReplyTo(null);
  const draft = draftOfMessage(
    message.content,
    message.role === UI_ROLE.user ? (message.images ?? []) : []
  );
  const state = useStore.getState();
  state.patchComposerDraft(composerDraftKey(state.currentSessionId), {
    mode: COMPOSER_DRAFT_MODE.message,
    text: draft.text,
    files: draft.files,
    images: draft.images
  });
  afterFrames(1, () => {
    const input = document.querySelector<HTMLElement>("#message-input");
    if (!input) return;
    input.focus();
    placeCaretAtEnd(input);
  });
}

function lastSentMessageId(
  state: Pick<State, "order" | "messages" | "transcriptDisplay">
): string | undefined {
  return state.order.findLast((id) => {
    const message = state.messages.get(id);
    if (message?.role !== UI_ROLE.user) return false;
    const words = state.transcriptDisplay.get(id)?.userContent;
    return words != null && (words !== "" || (message.images?.length ?? 0) > 0);
  });
}

type ComposerEdit = { kind: "queued"; message: QueuedMessage } | { kind: "sent"; id: string };

export const COMPOSER_EDIT_KIND: ValueTable<ComposerEdit["kind"]> = {
  queued: "queued",
  sent: "sent"
};

export function previousComposerEdit(state: State): ComposerEdit | undefined {
  if (state.editingId || selectPendingFiles(state).length || selectPendingImages(state).length)
    return undefined;
  const queued = state.queuedMessages.findLast(isWaitingQueuedMessage);
  if (queued) return { kind: COMPOSER_EDIT_KIND.queued, message: queued };
  if (state.currentSessionId !== null && editStopsRun(state, state.currentSessionId))
    return undefined;
  const id = lastSentMessageId(state);
  return id === undefined ? undefined : { kind: COMPOSER_EDIT_KIND.sent, id };
}

export function replyToMessage(
  id: string,
  role: typeof UI_ROLE.user | typeof UI_ROLE.assistant
): void {
  const message = useStore.getState().messages.get(id);
  if (!message || !message.content.trim()) return;
  quoteInReply({
    messageId: message.sourceMessageId ?? message.id,
    role,
    content: message.content
  });
  afterFrames(1, () => {
    document.querySelector<HTMLElement>("#message-input")?.focus();
  });
}
