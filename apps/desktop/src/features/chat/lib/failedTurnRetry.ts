import { UI_ROLE } from "@/stores/types";
import { useStore, type UiMessage } from "@/stores";
import type { UiMessageOf } from "@/stores/types";
import { sendMessage } from "@/actions/messages";
import { selectDraft } from "@/stores/composer-draft";
import { isHiddenUserRow } from "@/stores/transcript-display";

interface TranscriptView {
  readonly running: boolean;
  readonly order: ReadonlyArray<string>;
  readonly messages: ReadonlyMap<string, UiMessage>;
}

const opensTurn = (message: UiMessage): boolean =>
  (message.role === UI_ROLE.user && !isHiddenUserRow(message)) ||
  message.role === UI_ROLE.automation;

function failedTurnPrompt(
  view: TranscriptView,
  errorId: string
): UiMessageOf<typeof UI_ROLE.user> | undefined {
  if (view.running) return undefined;
  const error = view.messages.get(errorId);
  if (error?.role !== UI_ROLE.error || error.turnId === undefined) return undefined;
  const at = view.order.lastIndexOf(errorId);
  if (at < 0) return undefined;
  for (const id of view.order.slice(at + 1)) {
    const later = view.messages.get(id);
    if (later !== undefined && (opensTurn(later) || later.role === UI_ROLE.error)) return undefined;
  }
  let prompt: UiMessageOf<typeof UI_ROLE.user> | undefined;
  for (const id of view.order.slice(0, at)) {
    const message = view.messages.get(id);
    if (
      message?.role === UI_ROLE.user &&
      message.turnId === error.turnId &&
      message.turnShell !== true &&
      message.sender === undefined &&
      message.questionAnswerId === undefined &&
      message.connection === undefined &&
      (message.content.trim() !== "" || (message.images?.length ?? 0) > 0)
    )
      prompt = message;
  }
  return prompt;
}

export function useCanRetryFailedTurn(errorId: string): boolean {
  return useStore((state) => failedTurnPrompt(state, errorId) !== undefined);
}

export async function retryFailedTurn(errorId: string): Promise<boolean> {
  const state = useStore.getState();
  const prompt = failedTurnPrompt(state, errorId);
  if (prompt === undefined) return false;
  const draft = selectDraft(state);
  state.setEditingId(prompt.id);
  const sent = await sendMessage(prompt.content, {
    ...(prompt.images === undefined ? {} : { images: prompt.images }),
    ...(prompt.replyTo === undefined ? {} : { replyTo: prompt.replyTo }),
    ...(prompt.recipe === undefined ? {} : { recipe: prompt.recipe })
  });
  const after = useStore.getState();
  if (!sent && after.editingId === prompt.id) {
    after.setEditingId(null);
    after.setDraft(draft);
  }
  return sent;
}
