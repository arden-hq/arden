import { useEffect, useState, type ReactNode } from "react";
import { selectSettledSession } from "@/stores/session-sets";
import clsx from "clsx";
import { useStore } from "@/stores";
import { selectSessionSpaceKey } from "@/stores/session-space";
import { isAtSpaceHome } from "@/domain/chat/sessionPresentation";
import { fetchSpaceDetail } from "@/actions/spaces/records";
import { SpaceHomeStatus } from "./SpaceActions";
import { SpaceLoadState } from "./SpaceLoadState";
import "@/features/spaces/space.css";
import { useDepsChanged } from "@/hooks/useDepsChanged";

export function SpaceRoom({
  spaceKey,
  renderChat
}: {
  spaceKey: string;
  renderChat: (input: { headerTitle?: string; hostStatus?: ReactNode }) => ReactNode;
}) {
  const detail = useStore((s) => s.spaces.detailByKey[spaceKey]);
  const phase = useStore((s) => s.spaces.detailPhaseByKey[spaceKey] ?? "idle");
  const currentSessionId = useStore((s) => s.currentSessionId);
  const currentSessionSpaceKey = useStore((s) => selectSessionSpaceKey(s, s.currentSessionId));
  const currentSession = useStore((s) =>
    s.currentSessionId === null ? undefined : selectSettledSession(s)
  );
  const atHome = isAtSpaceHome({
    spaceKey,
    currentSessionId,
    currentSession,
    conversationSessionId: detail?.conversation_session_id
  });
  const spaceSessionReady =
    currentSessionId !== null && (currentSessionSpaceKey === spaceKey || atHome);
  const [failedRefreshSpace, setFailedRefreshSpace] = useState<string>();
  const detailFailed = !detail && phase === "error";

  const readyChanged = useDepsChanged([phase === "ready"]);
  if (readyChanged) setFailedRefreshSpace(undefined);
  useEffect(() => {
    if (phase !== "error" || !detail) return;
    const timer = window.setTimeout(() => setFailedRefreshSpace(spaceKey), 1_000);
    return () => window.clearTimeout(timer);
  }, [spaceKey, detail, phase]);

  useEffect(() => {
    void fetchSpaceDetail(spaceKey);
  }, [spaceKey]);

  if (!spaceSessionReady) {
    return (
      <div className="board-space board-space--loading">
        <div className="board-space-loading">
          <SpaceLoadState spaceKey={spaceKey} failed={detailFailed} fill />
        </div>
      </div>
    );
  }

  const refreshFailed = phase !== "ready" && failedRefreshSpace === spaceKey;
  const retry = () => void fetchSpaceDetail(spaceKey);
  return (
    <section
      className={clsx("space-room", atHome && "space-home")}
      aria-label={detail ? `${detail.title} space` : "Space"}
    >
      <div className="space-room__main">
        {renderChat(
          atHome
            ? {
                ...(detail ? { headerTitle: detail.title } : {}),
                hostStatus: (
                  <SpaceHomeStatus
                    spaceKey={spaceKey}
                    loaded={!!detail}
                    coldFailure={phase === "error"}
                    refreshFailed={refreshFailed}
                    onRetry={retry}
                  />
                )
              }
            : {}
        )}
      </div>
    </section>
  );
}
