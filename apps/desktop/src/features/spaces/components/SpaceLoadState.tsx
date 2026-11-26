import { useCallback } from "react";
import { fetchSpaceDetail } from "@/actions/spaces/records";
import { useHeldForOutage } from "@/lib/desktop/serviceScreen";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { LoadingMark } from "@/components/domain/LoadingMark";
import { useLoadingSlot } from "@/components/ui/useLoadingSlot";
import "@/features/spaces/space.css";

export function SpaceLoadState({
  spaceKey,
  failed,
  frame,
  onRetry
}: {
  spaceKey: string | null;
  failed: boolean;
  frame: SpaceLoadStateFrame;
  onRetry?: () => void;
}): React.JSX.Element {
  const retry = useCallback(() => {
    if (onRetry) onRetry();
    else if (spaceKey !== null) void fetchSpaceDetail(spaceKey);
  }, [onRetry, spaceKey]);
  const held = useHeldForOutage({ failed, retry });
  const slot = useLoadingSlot(!failed || held);
  const fill = frame === SPACE_LOAD_STATE_FRAME.page;
  const state =
    failed && !held ? (
      <Callout
        tone="bad"
        title="Couldn’t load this Space"
        action={
          <Button size="sm" onClick={retry}>
            Retry
          </Button>
        }
      />
    ) : (
      <LoadingMark
        shown={slot.shown}
        label="Loading the Space…"
        spaceKey={spaceKey}
        fill={fill}
        block={!fill}
      />
    );
  if (!fill) return state;
  return (
    <div className="board-space board-space--loading">
      <div className="board-space-loading">{state}</div>
    </div>
  );
}

const SPACE_LOAD_STATE_FRAME = { page: "page", inline: "inline" } as const;
type SpaceLoadStateFrame = (typeof SPACE_LOAD_STATE_FRAME)[keyof typeof SPACE_LOAD_STATE_FRAME];
