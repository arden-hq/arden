import { isAskCall } from "@arden-hq/protocol/views";
import type { TurnMeta } from "@/stores/types";

export function hasVisibleTurnWork({
  turn,
  showReasoning
}: {
  turn: Pick<TurnMeta, "hasWork" | "hasToolWork" | "toolCalls"> | undefined;
  showReasoning: boolean;
}): boolean {
  if (turn?.hasWork !== true) return false;
  if (showReasoning) return true;
  const calls = turn.toolCalls ?? [];
  const onlyAsked = calls.length > 0 && calls.every((call) => isAskCall(call.name));
  return turn.hasToolWork !== false && !onlyAsked;
}
