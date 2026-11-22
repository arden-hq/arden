import { useEffect } from "react";
import {
  forgetLandingFailure,
  landWhereNothingIsOpen,
  retryLanding,
  useLanding
} from "@/actions/landing";
import { useStore } from "@/stores";
import { selectMainSpaceId } from "@/stores/session-space";
import { SpaceLoadState } from "./SpaceLoadState";

export function MainLanding() {
  const connected = useStore((s) => s.connected);
  const mainId = useStore(selectMainSpaceId);
  const panelOpen = useStore((s) => s.workspace !== null);
  const failed = useLanding((s) => s.failed);
  useEffect(() => {
    if (!connected) forgetLandingFailure();
    else if (!panelOpen) void landWhereNothingIsOpen();
  }, [connected, mainId, panelOpen]);
  return (
    <SpaceLoadState
      spaceKey={mainId}
      failed={failed}
      onRetry={() => void retryLanding()}
      frame="page"
    />
  );
}
