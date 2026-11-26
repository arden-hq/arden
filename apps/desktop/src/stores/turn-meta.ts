import type { TurnMeta } from "@/stores/message-types";
import { UNKNOWN_AUTHORITY } from "@/stores/work-authority";

export type TurnTimes = Pick<TurnMeta, "startedAt" | "endedAt" | "durationMs">;

export function turnMeta(times: TurnTimes): TurnMeta {
  return {
    ...times,
    hasWork: false,
    hasToolWork: true,
    toolCalls: [],
    workBefore: UNKNOWN_AUTHORITY
  };
}
