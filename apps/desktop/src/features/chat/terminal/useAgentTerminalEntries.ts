import { isShellCommandTool } from "@/domain/approval/approvalCommand";
import { type AgentTerminalEntry, projectAgentTerminals } from "@/features/chat/lib/agentTerminal";
import { useStore } from "@/stores/index";
import { useShallow } from "zustand/react/shallow";

export function useAgentTerminalEntries(sessionId: string): AgentTerminalEntry[] {
  const messages = useStore(
    useShallow((state) =>
      state.currentSessionId !== sessionId
        ? []
        : state.order.flatMap((id) => {
            const message = state.messages.get(id);
            return message?.role === "activity" &&
              message.activity.items.some((item) => isShellCommandTool(item.kind))
              ? [message]
              : [];
          })
    )
  );
  const approvals = useStore((state) => state.pendingApprovals);
  const activeRunId = useStore((state) => state.currentRunId);
  const activeTurnId = useStore((state) => state.currentTurnId);
  const terminalRunIds = useStore((state) => state.terminalRunIds);
  return projectAgentTerminals({
    messages,
    pendingApprovals: approvals,
    activeRunId,
    activeTurnId,
    terminalRunIds
  });
}
