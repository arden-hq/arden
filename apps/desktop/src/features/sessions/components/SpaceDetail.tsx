import { BlurSwap } from "@/components/ui/BlurSwap";
import { useWorkingStripText } from "@/stores/working-strip-text";
import type { SpaceItem } from "@/features/sessions/lib/useSpaces";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";

/** The one line under a Space's name: what it is doing now, or what it last
    said. The sidebar row and the tile's hover both read it from here. */
export function SpaceDetail({
  space: { space, ask, state, workingSessionId, workingRunId }
}: {
  readonly space: SpaceItem;
}): React.JSX.Element | null {
  const working = state === "working" || state === "blocked";
  const text = useWorkingStripText({ sessionId: workingSessionId, runId: workingRunId });
  const { readout } = useSessionLiveStatus({
    sessionId: workingSessionId,
    runId: workingRunId,
    observeProgress: false
  });
  const idle = ask ?? space.last_line ?? space.unseen?.line ?? null;
  const label = working ? (text ?? readout.text) : idle;
  if (!label) return null;
  return (
    <BlurSwap swapKey={label} className="max-w-full">
      <span className="truncate">{label}</span>
    </BlurSwap>
  );
}
