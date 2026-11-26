import { BlurSwap } from "@/components/ui/BlurSwap";
import { useWorkingStripText } from "@/stores/working-strip-text";
import type { SpaceItem } from "@/features/sessions/lib/useSpaces";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import { SPACE_MARK_STATE } from "@/components/domain/space-mark/causticRenderer";

export function SpaceDetail({
  space: { space, ask, state, workingSessionId, workingRunId }
}: {
  readonly space: SpaceItem;
}): React.JSX.Element | null {
  const working = state === SPACE_MARK_STATE.working || state === SPACE_MARK_STATE.blocked;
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
