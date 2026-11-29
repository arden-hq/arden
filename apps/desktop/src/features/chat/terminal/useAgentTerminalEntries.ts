import { UI_ROLE } from "@/stores/message-types";
import { type AgentTerminalEntry, projectAgentTerminals } from "@/features/chat/lib/agentTerminal";
import { useStore } from "@/stores/index";
import { useDenseArray } from "@/lib/react/useDenseArray";
import { useMemo } from "react";

const NO_ENTRIES: readonly AgentTerminalEntry[] = [];

export function useAgentTerminalEntries(
  sessionId: string,
  visible: boolean
): readonly AgentTerminalEntry[] {
  const messages = useStore(
    useDenseArray((state) =>
      !visible || state.currentSessionId !== sessionId
        ? []
        : state.order.flatMap((id) => {
            const message = state.messages.get(id);
            return message?.role === UI_ROLE.activity &&
              (state.transcriptDisplay.get(id)?.agentTerminalCount ?? 0) > 0
              ? [message]
              : [];
          })
    )
  );
  const approvals = useStore((state) => (visible ? state.pendingApprovals : undefined));
  const activeRunId = useStore((state) => (visible ? state.currentRunId : undefined));
  const activeTurnId = useStore((state) => (visible ? state.currentTurnId : undefined));
  const terminalRunIds = useStore((state) => (visible ? state.terminalRunIds : undefined));
  return useMemo(() => {
    if (approvals === undefined || terminalRunIds === undefined) return NO_ENTRIES;
    return projectAgentTerminals({
      messages,
      pendingApprovals: approvals,
      activeRunId: activeRunId ?? null,
      activeTurnId: activeTurnId ?? null,
      terminalRunIds
    });
  }, [messages, approvals, activeRunId, activeTurnId, terminalRunIds]);
}

export function useAgentTerminalCount(sessionId: string, visible: boolean): number {
  const order = useStore((state) =>
    visible && state.currentSessionId === sessionId ? state.order : undefined
  );
  const display = useStore((state) =>
    visible && state.currentSessionId === sessionId ? state.transcriptDisplay : undefined
  );
  return useMemo(() => {
    if (order === undefined || display === undefined) return 0;
    let count = 0;
    for (const id of order) count += display.get(id)?.agentTerminalCount ?? 0;
    return count;
  }, [order, display]);
}
