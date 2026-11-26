import { useTimeTicker } from "@/hooks/useTimeTicker";
import { type ChatLimitState, chatLimitState, CHAT_LIMIT_STATE_KIND } from "@/lib/planLimits";
import { usePlanLimitsStore } from "@/stores/plan-limits";

export function useChatLimitState(): { readonly state: ChatLimitState; readonly now: number } {
  const plan = usePlanLimitsStore((state) => state.report?.plans[0]);
  const settings = usePlanLimitsStore((state) => state.settings);
  const closedLowNote = usePlanLimitsStore((state) => state.closedLowNote);
  const now = useTimeTicker(60000);
  const state = chatLimitState(plan, settings, now);
  if (state.kind === CHAT_LIMIT_STATE_KIND.low && state.window.resets_at === closedLowNote) {
    return { state: { kind: "clear" }, now };
  }
  return { state, now };
}
