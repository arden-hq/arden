import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import { useStore } from "@/stores";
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
      reading: false
    }
  });
  if (status === undefined) return null;
  return (
    <LiveTraceRowView
      readout={activity.readout}
      mirror={mirror ? { sessionId, runId: null } : undefined}
    />
  );
}
