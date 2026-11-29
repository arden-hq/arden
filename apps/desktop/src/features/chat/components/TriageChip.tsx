import { AnimatePresence, useIsPresent } from "motion/react";
import { resolveConnection } from "@/actions/connections";
import { acceptTriage, closeTriageReceipt, dismissTriage, undoTriage } from "@/actions/triage";
import { ConnectionRequest } from "@/components/domain/ConnectionRequest";
import { SpaceName } from "@/components/domain/space-mark/SpaceName";
import { Mail, Plug } from "@/components/icons";
import { BareButton } from "@/components/ui/Button";
import { CloseButton } from "@/components/ui/CloseButton";
import { Collapse } from "@/components/ui/Collapse";
import { PresenceRise } from "@/components/ui/PresenceRise";
import { connectionTitle } from "@/domain/approval/connectionSnapshot";
import { SECTION_ENTER } from "@/features/chat/lib/composerMotion";
import { ICON } from "@/lib/theme/icons";
import { useStore, type PendingConnection } from "@/stores";
import { selectSettledSession } from "@/stores/session-sets";
import { selectMainSpaceId } from "@/stores/session-space";
import { triageSuggestion } from "@/stores/triage-domain";
import { useTaskConnections } from "./chatApprovals";

export function TriageChip(): React.JSX.Element {
  const sessionId = useStore((state) => state.currentSessionId);
  const filed = useStore((state) =>
    state.currentSessionId ? state.triage.filedBySession[state.currentSessionId] : undefined
  );
  const session = useStore(selectSettledSession);
  const mainId = useStore(selectMainSpaceId);
  const suggestion = session === undefined ? undefined : triageSuggestion(session, mainId);
  const show = sessionId !== null && (filed !== undefined || suggestion !== undefined);

  return (
    <Collapse open={show}>
      <div className="board-triage-chip flex justify-center pb-2">
        {sessionId !== null && (filed !== undefined || suggestion !== undefined) && (
          <div className="inline-flex max-w-full items-center gap-1 rounded-control bg-surface-soft shadow-[var(--shadow-1)] py-1 pr-1.5 pl-3 text-metadata text-ink-soft">
            {filed !== undefined ? (
              <>
                <span className="inline-flex min-w-0 items-center gap-1">
                  <span className="shrink-0">{filed.created ? "Now a space:" : "Moved to"}</span>
                  <SpaceName spaceKey={filed.spaceId} className="font-medium text-ink">
                    {filed.title}
                  </SpaceName>
                </span>
                <BareButton
                  onClick={() => void undoTriage(sessionId)}
                  className="shrink-0 rounded-control px-1.5 transition-colors duration-[var(--motion-snap)] ease-[var(--smooth-out)] [@media(hover:hover)]:hover:bg-state-hover-bg [@media(hover:hover)]:hover:text-ink"
                >
                  Undo
                </BareButton>
              </>
            ) : (
              suggestion !== undefined && (
                <BareButton
                  onClick={() => void acceptTriage(sessionId)}
                  title={suggestion.rationale}
                  className="inline-flex min-w-0 items-center gap-1 transition-transform duration-[var(--motion-snap)] ease-[var(--smooth-out)] active:scale-[0.98] [@media(hover:hover)]:hover:text-ink"
                >
                  <span className="shrink-0">
                    {suggestion.kind === "move" ? "Move to" : "Make it a space:"}
                  </span>
                  <span className="flex min-w-0">
                    {suggestion.kind === "move" ? (
                      <SpaceName spaceKey={suggestion.spaceId} className="font-medium text-ink">
                        {suggestion.title}
                      </SpaceName>
                    ) : (
                      <span className="truncate font-medium text-ink">{suggestion.title}</span>
                    )}
                    <span className="truncate">
                      ?{suggestion.kind === "move" && " Uses that Space’s local folders."}
                    </span>
                  </span>
                </BareButton>
              )
            )}
            <CloseButton
              variant="bare"
              onClick={() =>
                filed !== undefined ? closeTriageReceipt(sessionId) : dismissTriage(sessionId)
              }
              aria-label={filed !== undefined ? "Close" : "Dismiss suggestion"}
              data-hit="24"
              className="grid shrink-0 size-5 place-items-center rounded-control text-whisper transition-colors duration-[var(--motion-snap)] ease-[var(--smooth-out)] [@media(hover:hover)]:hover:bg-state-hover-bg [@media(hover:hover)]:hover:text-ink-soft"
            />
          </div>
        )}
      </div>
    </Collapse>
  );
}

function ConnectionBannerRequest({ connection }: { connection: PendingConnection }) {
  const isPresent = useIsPresent();
  const Icon = connection.integrationId === "gmail" ? Mail : Plug;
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
