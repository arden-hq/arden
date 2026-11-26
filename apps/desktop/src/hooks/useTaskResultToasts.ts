import { useStore } from "@/stores";
import { backgroundAgentToast, isTerminalStatus } from "@/lib/toast/taskToast";
import { showToast } from "@/lib/toast/toast";
import { useSubscription } from "@/lib/react/useSubscription";

export function useTaskResultToasts(): void {
  useSubscription(() => {
    type Rows = ReturnType<typeof useStore.getState>["backgroundAgents"]["rows"];
    const handleRows = (rows: Rows, previousRows?: Rows) => {
      const agentSessionIds = new Set(
        Object.values(rows).flatMap((agent) => agent.childSessionId ?? [])
      );
      for (const [rowKey, agent] of Object.entries(rows)) {
        if (!isTerminalStatus(agent.status)) continue;
        const previous = previousRows?.[rowKey];
        if (!previous || isTerminalStatus(previous.status)) continue;
        if (agentSessionIds.has(agent.sessionId)) {
          continue;
        }
        const { currentSessionId } = useStore.getState();
        const toast = backgroundAgentToast(agent, currentSessionId);
        if (toast) showToast(toast);
      }
    };

    handleRows(useStore.getState().backgroundAgents.rows);
    const unsubscribe = useStore.subscribe((state, prevState) => {
      if (state.backgroundAgents.rows === prevState.backgroundAgents.rows) return;
      handleRows(state.backgroundAgents.rows, prevState.backgroundAgents.rows);
    });
    return unsubscribe;
  }, []);
}
