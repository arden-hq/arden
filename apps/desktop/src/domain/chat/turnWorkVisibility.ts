import { isAskCall } from "@arden-hq/protocol/views";
import type { TurnMeta } from "@/stores/types";

export function hasVisibleTurnWork({
  turn
}: {
  turn: Pick<TurnMeta, "hasWork" | "hasToolWork" | "toolCalls"> | undefined;
}): boolean {
  if (turn?.hasWork !== true) return false;
  const calls = turn.toolCalls ?? [];
  const onlyAsked = calls.length > 0 && calls.every((call) => isAskCall(call.name));
  return turn.hasToolWork !== false && !onlyAsked;
}
