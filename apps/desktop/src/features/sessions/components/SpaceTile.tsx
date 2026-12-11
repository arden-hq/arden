import { LAST_LINE, SPACE_UNSEEN } from "@arden-hq/protocol/spaces";
import { navigateToSpace } from "@/actions/navigation";
import { SPACE_MARK_STATE } from "@/components/domain/space-mark/causticRenderer";
import { SPACE_ROW_MARK_SIZE, SpaceMark } from "@/components/domain/space-mark/SpaceMark";
import { CORNER } from "@/components/layout/corners";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button, type ButtonProps } from "@/components/ui/Button";
import { railDot } from "@/components/workspace/RailDot";
import { spaceRowStatus } from "@/features/sessions/lib/spaceRowStatus";
import type { SpaceItem } from "@/features/sessions/lib/useSpaces";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import { useWorkingStripText } from "@/stores/working-strip-text";

export function SpaceDetail({
  space: { space, ask, state, workingSessionId, workingRunId }
}: {
  readonly space: SpaceItem;
}): React.JSX.Element | null {
  const working = state === SPACE_MARK_STATE.working || state === SPACE_MARK_STATE.blocked;
  const unseenLine = space.unseen.kind === SPACE_UNSEEN.unseen ? space.unseen.line : null;
  const lastLine = space.last_line.kind === LAST_LINE.line ? space.last_line.text : null;
  const label = ask ?? lastLine ?? unseenLine;
  if (!working && !label) return null;
  return (
    <BlurSwap swapKey={working ? WORKING_SWAP_KEY : (label ?? "")} className="max-w-full">
      {working ? (
        <WorkingSpaceDetail sessionId={workingSessionId} runId={workingRunId} />
      ) : (
        <span className="truncate">{label}</span>
      )}
    </BlurSwap>
  );
}

const WORKING_SWAP_KEY = "\u0000working";

function WorkingSpaceDetail({
  sessionId,
  runId
}: {
  readonly sessionId: string | null;
  readonly runId: string | null;
}): React.JSX.Element | null {
  const text = useWorkingStripText({ sessionId, runId });
  const { readout } = useSessionLiveStatus({ sessionId, runId, observeProgress: false });
  const fallback = readout.step === "composing" || readout.step === "settling" ? "" : readout.text;
  const label = text ?? fallback;
  if (!label) return null;
  return (
    <BlurSwap swapKey={label} className="max-w-full">
      <span className="truncate">{label}</span>
    </BlurSwap>
  );
}

export function SpaceTile({
  space: item,
  ...rest
}: {
  readonly space: SpaceItem;
} & Omit<ButtonProps, "children" | "size" | "iconOnly" | "onClick">): React.JSX.Element {
  const { space, ask, state, active, unread } = item;
  const status = spaceRowStatus(item);
  const said = [space.title, unread ? "Unread" : undefined, ask].filter(Boolean);
  return (
    <Button
      iconOnly
      size="lg"
      tooltip={
        <span className="flex min-w-0 flex-col">
          <span className="truncate">{space.title}</span>
          <span className="min-w-0 opacity-70">
            <SpaceDetail space={item} />
          </span>
        </span>
      }
      className="space-tile"
      {...CORNER.row}
      aria-label={said.join(", ")}
      aria-current={active ? "page" : undefined}
      data-active={active || undefined}
      data-space-key={space.key}
      onClick={() => void navigateToSpace(space.key)}
      {...rest}
    >
      <SpaceMark spaceKey={space.key} state={state} size={SPACE_ROW_MARK_SIZE} />
      {status.dot && railDot(status.dot, { ringed: true, hollow: status.hollow }).mark}
    </Button>
  );
}
