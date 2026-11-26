import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import { toggleWorkPeek } from "@/actions/workPeek";
import { useStore } from "@/stores";
import { selectLatestTurnId } from "@/stores/work-peek";
import { delegatedWorkState, selectAgentActivityRows } from "@/stores/background-agent-domain";
import { LiveTraceRowView } from "@/features/chat/components/LiveTraceRow";

export function DelegatedWorkRow({
  sessionId,
  mirror = false
}: {
  sessionId: string | null;
  mirror?: boolean;
}): React.JSX.Element | null {
  const status = useStore((state) =>
    delegatedWorkState({ rows: selectAgentActivityRows(state), sessionId })
  );
  const activity = useSessionLiveStatus({
    sessionId,
    runId: null,
    live: {
      control: status === undefined || status === "running" ? { kind: "none" } : { kind: status },
      work: "tool",
      reading: false,
      call: null,
      thinking: false,
      answering: false
    }
  });
  // Only this chat's own row opens its newest turn's steps; the helper chat peek shows another session.
  const turnId = useStore((state) =>
    sessionId !== null && state.currentSessionId === sessionId ? selectLatestTurnId(state) : null
  );
  if (status === undefined) return null;
  return (
    <LiveTraceRowView
      readout={activity.readout}
      mirror={mirror ? { sessionId, runId: null } : undefined}
      onOpen={
        sessionId !== null && turnId !== null
          ? () => toggleWorkPeek({ sessionId, turnId })
          : undefined
      }
    />
  );
}
