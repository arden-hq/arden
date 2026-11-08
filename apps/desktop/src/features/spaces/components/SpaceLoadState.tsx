import { useCallback } from "react";
import { fetchSpaceDetail } from "@/actions/spaces/records";
import { useHeldForOutage } from "@/lib/desktop/serviceScreen";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { LoadingMark } from "@/components/domain/LoadingMark";
import { useLoadingSlot } from "@/components/ui/useLoadingSlot";

export function SpaceLoadState({
  spaceKey,
  failed,
  fill = false
}: {
  spaceKey: string;
  failed: boolean;
  fill?: boolean;
}) {
  const retry = useCallback(() => void fetchSpaceDetail(spaceKey), [spaceKey]);
  const held = useHeldForOutage({ failed, retry });
  const slot = useLoadingSlot(!failed || held);
  if (failed && !held)
    return (
      <Callout
        tone="bad"
        title="Couldn’t load this Space"
        action={
          <Button size="sm" onClick={retry}>
            Retry
          </Button>
        }
      />
    );
  return (
    <LoadingMark
      shown={slot.shown}
      label="Loading the Space…"
      spaceKey={spaceKey}
      fill={fill}
      block={!fill}
    />
  );
}
