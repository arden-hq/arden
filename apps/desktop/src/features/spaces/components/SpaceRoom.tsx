import { useState, type ReactNode } from "react";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useTimeout } from "@/lib/react/useTimeout";
import { selectSettledSession } from "@/stores/session-sets";
import { useStore } from "@/stores";
import { selectSessionSpaceKey } from "@/stores/session-space";
import { isAtSpaceHome } from "@/domain/chat/sessionPresentation";
import { SPACE_CONVERSATION } from "@arden-hq/protocol/spaces";
import { fetchSpaceDetail } from "@/actions/spaces/records";
import { SpaceHomeStatus } from "./SpaceActions";
import { SpaceLoadState } from "./SpaceLoadState";
import { ViewFill, ViewFillMain } from "@/components/layout/ViewFill";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { LOAD_PHASE } from "@/lib/data/loadView";

export function SpaceRoom({
  spaceKey,
  renderChat
}: {
  spaceKey: string;
  renderChat: (input: { headerTitle?: string; hostStatus?: ReactNode }) => ReactNode;
}): React.JSX.Element {
  const detail = useStore((s) => s.spaces.detailByKey[spaceKey]);
  const phase = useStore((s) => s.spaces.detailPhaseByKey[spaceKey] ?? "idle");
  const currentSessionId = useStore((s) => s.currentSessionId);
  const currentSessionSpaceKey = useStore((s) => selectSessionSpaceKey(s, s.currentSessionId));
  const currentSession = useStore((s) =>
    s.currentSessionId === null ? null : (selectSettledSession(s) ?? null)
  );
  const atHome = isAtSpaceHome({
    spaceKey,
    currentSessionId,
    currentSession,
    conversationSessionId:
      detail?.conversation.kind === SPACE_CONVERSATION.opened
        ? detail.conversation.session_id
        : null
  });
  const spaceSessionReady =
    currentSessionId !== null && (currentSessionSpaceKey === spaceKey || atHome);
  const [failedRefreshSpace, setFailedRefreshSpace] = useState<string>();
  const detailFailed = !detail && phase === LOAD_PHASE.error;

  const readyChanged = useDepsChanged([phase === LOAD_PHASE.ready]);
  if (readyChanged) setFailedRefreshSpace(undefined);
  useTimeout(
    () => setFailedRefreshSpace(spaceKey),
    phase === LOAD_PHASE.error && detail ? 1_000 : null,
    {
      restartOn: [spaceKey, detail]
    }
  );

  useAsyncWork(() => fetchSpaceDetail(spaceKey), [spaceKey]);

  if (!spaceSessionReady) {
    return <SpaceLoadState spaceKey={spaceKey} failed={detailFailed} frame="page" />;
  }

  const refreshFailed = phase !== LOAD_PHASE.ready && failedRefreshSpace === spaceKey;
  const retry = () => void fetchSpaceDetail(spaceKey);
  return (
    <ViewFill as="section" place="column" label={detail ? `${detail.title} space` : "Space"}>
      <ViewFillMain>
        {renderChat(
          atHome
            ? {
                ...(detail ? { headerTitle: detail.title } : {}),
                hostStatus: (
                  <SpaceHomeStatus
                    spaceKey={spaceKey}
                    loaded={!!detail}
                    coldFailure={phase === LOAD_PHASE.error}
                    refreshFailed={refreshFailed}
                    onRetry={retry}
                  />
                )
              }
            : {}
        )}
      </ViewFillMain>
    </ViewFill>
  );
}
