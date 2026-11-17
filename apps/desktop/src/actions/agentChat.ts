import { useStore, type BackgroundAgent } from "@/stores";
import { activityItemsOf } from "@/stores/activity-item";
import { isAgent } from "@/domain/activity/agent";

export function openAgentChat(agent: BackgroundAgent): void {
  const childSessionId = agent.childSessionId;
  if (!childSessionId) return;
  const state = useStore.getState();
  let rootId = agent.parentToolCallId
    ? state.activityItemIndex.get(agent.parentToolCallId)
    : undefined;
  if (!rootId) {
    outer: for (const [messageId, message] of state.messages) {
      for (const item of activityItemsOf(message)) {
        if (isAgent(item) && item.childAgent?.childSessionId === childSessionId) {
          rootId = messageId;
          break outer;
        }
      }
    }
  }
  state.setWorkPeek(null);
  state.setAgentChatPeek({ sessionId: childSessionId, anchorMessageId: rootId ?? null });
}
