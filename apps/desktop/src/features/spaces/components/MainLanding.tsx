import { useAsyncWork } from "@/lib/react/useAsyncWork";
import {
  forgetLandingFailure,
  landWhereNothingIsOpen,
  retryLanding,
  useLanding
} from "@/actions/landing";
import { useStore } from "@/stores";
import { selectMainSpaceId } from "@/stores/session-space";
import { SpaceLoadState } from "./SpaceLoadState";

export function MainLanding(): React.JSX.Element {
  const connected = useStore((s) => s.connected);
  const mainId = useStore(selectMainSpaceId);
  const panelOpen = useStore((s) => s.workspace !== null);
  const failed = useLanding((s) => s.failed);
  useAsyncWork(() => {
    if (!connected) return forgetLandingFailure();
    return panelOpen ? undefined : landWhereNothingIsOpen();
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
