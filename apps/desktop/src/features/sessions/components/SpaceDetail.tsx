import { LAST_LINE, SPACE_UNSEEN } from "@arden-hq/protocol/spaces";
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
  const unseenLine = space.unseen.kind === SPACE_UNSEEN.unseen ? space.unseen.line : null;
  const lastLine = space.last_line.kind === LAST_LINE.line ? space.last_line.text : null;
  const idle = ask ?? lastLine ?? unseenLine;
  const label = working ? (text ?? readout.text) : idle;
  if (!label) return null;
  return (
    <BlurSwap swapKey={label} className="max-w-full">
      <span className="truncate">{label}</span>
    </BlurSwap>
  );
}
