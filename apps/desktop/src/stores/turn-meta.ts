import type { TurnMeta } from "@/stores/message-types";
import { UNKNOWN_AUTHORITY } from "@/stores/work-authority";

export type TurnTimes = Pick<TurnMeta, "startedAt" | "endedAt" | "durationMs">;

const NO_TOOL_CALLS: TurnMeta["toolCalls"] = [];

export function turnMeta(times: TurnTimes): TurnMeta {
  return {
    ...times,
    hasWork: false,
    hasToolWork: true,
    toolCalls: NO_TOOL_CALLS,
    workBefore: UNKNOWN_AUTHORITY
  };
}
