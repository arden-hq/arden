import { UI_ROLE } from "@/stores/message-types";
import type { AssistantMessage, UiMessage } from "@/stores/message-types";
import type { TranscriptDisplayMeta } from "@/stores/transcript-display";
import { ASSISTANT_TEXT_PHASE } from "@/lib/protocolValues/chat";

type AnswerRow = UiMessage | TranscriptDisplayMeta;

function phaseOf(row: AnswerRow): AssistantMessage["assistantPhase"] | undefined {
  return row.role === UI_ROLE.assistant ? row.assistantPhase : undefined;
}

export function turnAnswerId(
  itemIds: readonly string[],
  rowOf: (id: string) => AnswerRow | undefined
): string | null {
  const marked = itemIds.findLast((id) => {
    const row = rowOf(id);
    return row !== undefined && phaseOf(row) === ASSISTANT_TEXT_PHASE.finalAnswer;
  });
  if (marked !== undefined) return marked;
  return (
    itemIds.findLast((id) => {
      const row = rowOf(id);
      return row?.role === UI_ROLE.assistant && phaseOf(row) !== ASSISTANT_TEXT_PHASE.commentary;
    }) ?? null
  );
}
