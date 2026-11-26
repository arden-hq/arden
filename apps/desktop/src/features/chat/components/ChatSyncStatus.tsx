import { useCallback } from "react";
import { serviceBridge } from "@/lib/desktop/bridge";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { serviceLifecycle } from "@/lib/desktop/serviceLifecycle";
import { useHeldForOutage } from "@/lib/desktop/serviceScreen";
import { retrySessionSync } from "@/session-sync/client";
import { useSessionSync } from "@/session-sync/useSessionSync";
import {
  SESSION_SYNC_FAILURE_REASON,
  SESSION_SYNC_STATE_PHASE
} from "@/session-sync/stateMachineTypes";
import { SERVICE_STATUS } from "@/lib/desktop/bridgeValues";

export function ChatSyncStatus({
  sessionId
}: {
  readonly sessionId: string;
}): React.JSX.Element | null {
  const sync = useSessionSync({ sessionId });
  const retryAfterOutage = useCallback(() => retrySessionSync({ sessionId }), [sessionId]);
  const held = useHeldForOutage({
    failed: sync?.phase === SESSION_SYNC_STATE_PHASE.failed,
    retry: retryAfterOutage
  });
  if (held || sync?.phase !== SESSION_SYNC_STATE_PHASE.failed) return null;
  const invalid =
    sync.failure.reason === SESSION_SYNC_FAILURE_REASON.protocol ||
    sync.failure.reason === SESSION_SYNC_FAILURE_REASON.projection ||
    sync.failure.reason === SESSION_SYNC_FAILURE_REASON.http;
  const retry = (): void => {
    if (serviceLifecycle.getSnapshot()?.status === SERVICE_STATUS.failed) {
      void serviceBridge()
        .restart()
        .catch((error: unknown) => {
          console.error("[arden] Local service retry failed", error);
        });
      return;
    }
    retrySessionSync({ sessionId });
  };
  return (
    <div className="reading-column mb-2">
      <Callout
        tone="bad"
        title={invalid ? "Chat updates couldn’t be read." : "Chat updates are unavailable."}
        action={
          <Button size="sm" onClick={retry}>
            Retry
          </Button>
        }
      />
    </div>
  );
}
