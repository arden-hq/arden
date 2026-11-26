import { useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { MotionMark } from "@/components/ui/MotionMark";
import { PanelRows } from "@/components/ui/PanelRows";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { FactChip } from "@/components/ui/FactList";
import { PeekAgentRow, type RowStop } from "@/components/domain/PeekAgentRow";
import { navigateToSession } from "@/actions/navigation";
import { cancelAgent } from "@/actions/stop-run";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import {
  agentsWorkingFor,
  backgroundAgentKey,
  selectAgentActivityRows
} from "@/stores/background-agent-domain";
import { closeTaskPeek } from "@/stores/tasks";
import { BACKGROUND_AGENT_STATUS } from "@/stores/activity-types";

export function TaskAgentsChip({ sessionId }: { sessionId: string }): React.JSX.Element | null {
  const agents = useStore(
    useShallow((s) => agentsWorkingFor(selectAgentActivityRows(s), sessionId))
  );
  const [open, setOpen] = useState(false);
  const [stops, setStops] = useState<ReadonlyMap<string, RowStop["state"]>>(new Map());
  const anchor = useRef<HTMLButtonElement>(null);
  if (agents.length === 0) return null;
  const label = `${agents.length} ${agents.length === 1 ? "agent" : "agents"}`;
  const openChat = (childSessionId: string) => {
    setOpen(false);
    void navigateToSession(childSessionId).then(closeTaskPeek);
  };
  return (
    <>
      <FactChip
        ref={anchor}
        detail="Working for this Task"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
      >
        <MotionMark motion="relay" size={ICON.SM} className="text-accent" />
        <BlurSwap swapKey={label}>{label}</BlurSwap>
      </FactChip>
      <AnchoredPopover
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        align="end"
        dialog
        ariaLabel="Working for this Task"
        size="md"
        padding="tight"
        closeOnScroll
      >
        <PanelRows
          heading="Working for this Task"
          rows={agents.map((agent) => {
            const key = backgroundAgentKey(agent.sessionId, agent.taskId);
            const stop: RowStop = {
              state:
                stops.get(key) ??
                (agent.status === BACKGROUND_AGENT_STATUS.running ? "idle" : "sent"),
              run: () => {
                setStops((prior) => new Map(prior).set(key, "pending"));
                void cancelAgent(agent).then((ok) =>
                  setStops((prior) => new Map(prior).set(key, ok ? "sent" : "failed"))
                );
              }
            };
            return (
              <li key={key}>
                <PeekAgentRow
                  agent={agent}
                  stop={stop}
                  onOpen={() => {
                    if (agent.childSessionId) openChat(agent.childSessionId);
                  }}
                />
              </li>
            );
          })}
        />
      </AnchoredPopover>
    </>
  );
}
