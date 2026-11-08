import type { Role } from "@/stores";
import type { AssistantMessage } from "@/stores/types";

interface AnswerRow {
  readonly role: Role;
  readonly assistantPhase?: AssistantMessage["assistantPhase"] | undefined;
}

export function turnAnswerId(
  itemIds: readonly string[],
  rowOf: (id: string) => AnswerRow | undefined
): string | null {
  const marked = itemIds.findLast((id) => rowOf(id)?.assistantPhase === "final_answer");
  if (marked !== undefined) return marked;
  return (
    itemIds.findLast((id) => {
      const row = rowOf(id);
      return row?.role === "assistant" && row.assistantPhase !== "commentary";
    }) ?? null
  );
}
