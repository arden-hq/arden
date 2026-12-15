import { useCallback, useState, type ReactNode } from "react";
import { SPACE_CONVERSATION } from "@arden-hq/protocol/spaces";
import { RUN_PAGE, RUN_QUESTION_FILTER, RUN_QUESTION_STATE } from "@arden-hq/protocol/runs";
import { fetchSpaceDetail } from "@/actions/spaces/records";
import {
  forgetLandingFailure,
  landWhereNothingIsOpen,
  retryLanding,
  useLanding
} from "@/actions/landing";
import { LoadFailure } from "@/components/domain/LoadFailure";
import { LoadingMark } from "@/components/domain/LoadingMark";
import { ViewFill, ViewFillMain } from "@/components/layout/ViewFill";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { useLoadingSlot } from "@/components/ui/useLoadingSlot";
import { isAtSpaceHome } from "@/domain/chat/sessionPresentation";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { useHeldForOutage } from "@/lib/desktop/serviceScreen";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useTimeout } from "@/lib/react/useTimeout";
import { useStore } from "@/stores";
import { ONBOARDING_STEP } from "@/stores/pref-types";
import { useQuestionScope } from "@/stores/questions";
import { selectSettledSession } from "@/stores/session-sets";
import { selectMainSpaceId, selectSessionSpaceKey } from "@/stores/session-space";

export function SpaceLoadState({
  spaceKey,
  failed,
  frame,
  onRetry
}: {
  spaceKey: string | null;
  failed: boolean;
  frame: "page" | "inline";
  onRetry?: () => void;
}): React.JSX.Element {
  const retry = useCallback(() => {
    if (onRetry) onRetry();
    else if (spaceKey !== null) void fetchSpaceDetail(spaceKey);
  }, [onRetry, spaceKey]);
  const held = useHeldForOutage({ failed, retry });
  const slot = useLoadingSlot(!failed || held);
  const fill = frame === "page";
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
  return fill ? <ViewFill place="notice">{state}</ViewFill> : state;
}

function SpaceStatusFailure({ title, onRetry }: { title: string; onRetry: () => void }) {
  return (
    <div className="reading-column mb-2">
      <Callout
        tone="bad"
        title={title}
        action={
          <Button size="sm" onClick={onRetry}>
            Retry
          </Button>
        }
      />
    </div>
  );
}

function SpaceHomeStatus({
  spaceKey,
  loaded,
  coldFailure,
  refreshFailed,
  onRetry
}: {
  spaceKey: string;
  loaded: boolean;
  coldFailure: boolean;
  refreshFailed: boolean;
  onRetry: () => void;
}): React.JSX.Element | null {
  const { phase, retry } = useQuestionScope({
    filter: { kind: RUN_QUESTION_FILTER.space, space_id: spaceKey },
    state: RUN_QUESTION_STATE.actionable,
    page: { kind: RUN_PAGE.first }
  });
  const spaceHeld = useHeldForOutage({ failed: coldFailure || refreshFailed, retry: onRetry });
  const questionsHeld = useHeldForOutage({ failed: phase === LOAD_PHASE.error, retry });

  if (!loaded) {
    return coldFailure && !spaceHeld ? (
      <SpaceStatusFailure title="Couldn’t load this Space" onRetry={onRetry} />
    ) : null;
  }
  return (
    <>
      {refreshFailed && !spaceHeld && (
        <SpaceStatusFailure title="Couldn’t update this Space." onRetry={onRetry} />
      )}
      {phase === LOAD_PHASE.error && !questionsHeld && (
        <LoadFailure kind="questions" onRetry={retry} />
      )}
    </>
  );
}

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

  if (useDepsChanged([phase === LOAD_PHASE.ready])) setFailedRefreshSpace(undefined);
  useTimeout(
    () => setFailedRefreshSpace(spaceKey),
    phase === LOAD_PHASE.error && detail ? 1_000 : null,
    { restartOn: [spaceKey, detail] }
  );
  useAsyncWork(() => fetchSpaceDetail(spaceKey), [spaceKey]);

  if (!spaceSessionReady) {
    return (
      <SpaceLoadState
        spaceKey={spaceKey}
        failed={!detail && phase === LOAD_PHASE.error}
        frame="page"
      />
    );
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

export function MainLanding(): React.JSX.Element {
  const connected = useStore((s) => s.connected);
  const mainId = useStore(selectMainSpaceId);
  const panelOpen = useStore((s) => s.workspace !== null);
  const awaitingKickoff = useStore((s) => s.prefs.onboarding === ONBOARDING_STEP.kickoff);
  const failed = useLanding((s) => s.failed);
  useAsyncWork(() => {
    if (!connected) return forgetLandingFailure();
    return panelOpen || awaitingKickoff ? undefined : landWhereNothingIsOpen();
  }, [connected, mainId, panelOpen, awaitingKickoff]);
  return (
    <SpaceLoadState
      spaceKey={mainId}
      failed={failed}
      onRetry={() => void retryLanding()}
      frame="page"
    />
  );
}
