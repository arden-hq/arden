import { AnimatePresence, useIsPresent } from "motion/react";
import { PresenceRise } from "@/components/ui/PresenceRise";
import { SECTION_ENTER } from "@/features/chat/lib/composerMotion";
import { Mail, Plug } from "@/components/icons";
import { ConnectionRequest } from "@/components/domain/ConnectionRequest";
import { resolveConnection } from "@/actions/connections";
import { connectionTitle } from "@/domain/approval/connectionSnapshot";
import { useStore, type PendingConnection } from "@/stores";
import { ICON } from "@/lib/theme/icons";
import { GOOGLE_SERVICE_ID } from "@/lib/protocolValues/google";
import { useTaskConnections } from "./dockPages";

export function ConnectionBanner(): React.JSX.Element {
  const taskConnections = useTaskConnections();
  const connection = useStore((state) =>
    state.pendingConnections.find(
      (pending) =>
        !taskConnections.some(
          (task) => task.run_id === pending.runId && task.tool_call_id === pending.toolId
        )
    )
  );
  return (
    <AnimatePresence initial={false} mode="wait">
      {connection && (
        <ConnectionBannerRequest
          key={JSON.stringify([connection.runId, connection.toolId, connection.connectionId])}
          connection={connection}
        />
      )}
    </AnimatePresence>
  );
}

function ConnectionBannerRequest({ connection }: { connection: PendingConnection }) {
  const isPresent = useIsPresent();
  const Icon = connection.integrationId === GOOGLE_SERVICE_ID.gmail ? Mail : Plug;
  return (
    <PresenceRise
      as="section"
      enter={SECTION_ENTER}
      className="board-connection reading-column mb-2"
    >
      <div className="board-connection-banner chat-card rounded-panel border border-line flex items-start gap-3">
        <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-icon bg-surface-soft text-ink-soft">
          <Icon size={ICON.MD} />
        </span>
        <div className="min-w-0 flex-1">
          <ConnectionRequest
            connection={connection}
            mutable={isPresent}
            onResolve={(approved) =>
              isPresent ? resolveConnection(connection, approved) : Promise.resolve()
            }
          >
            <div className="chat-card-title text-ink">{connectionTitle(connection)}</div>
          </ConnectionRequest>
        </div>
      </div>
    </PresenceRise>
  );
}
