import { useRef, type ReactNode } from "react";
import { selectSettledSession, sessionById } from "@/stores/session-sets";
import { useStore } from "@/stores";
import { resolveChatHeader } from "@/features/chat/lib/header";
import { navigateToSession, navigateToSpace } from "@/actions/navigation";
import { navigateToAutomations } from "@/actions/navigation";
import { openTaskPeek } from "@/stores/tasks";
import { Messages } from "@/features/chat/components/Messages";
import { selectChatEmpty } from "@/features/chat/lib/emptyChat";
import { BrowserPagesControl } from "@/features/chat/browser/BrowserPagesControl";
import { ChatTerminalLayout } from "@/features/chat/terminal/ChatTerminalLayout";
import { Composer } from "@/features/chat/components/Composer";
import { ApprovalBanner } from "@/features/chat/components/ApprovalBanner";
import { ConnectionBanner } from "@/features/chat/components/ConnectionBanner";
import { TriageChip } from "@/features/chat/components/TriageChip";
import { useChatTriage } from "@/hooks/useChatTriage";
import { Button } from "@/components/ui/Button";
import { usePreview } from "@/components/domain/preview/usePreview";
import type { PreviewTarget } from "@/components/domain/preview/previewTarget";
import { automationsRemote } from "@/stores/server-lists";
import { SurfaceHead } from "@/components/layout/Layout";
import { SurfaceKindScope } from "@/components/layout/SurfaceKind";
import { useConversationReadMarker } from "@/features/chat/hooks/useConversationReadMarker";
import { ChatSyncStatus } from "@/features/chat/components/ChatSyncStatus";
import { ChatLoadErrors, ChatQuestions } from "@/features/chat/components/ChatQuestions";
import { automationRefOf } from "@/domain/automation/automationRef";
import { WorkflowReconcilers } from "@/features/chat/components/WorkflowReconcilers";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { RunCopyBar } from "@/features/chat/components/RunCopyBar";
import { ChatFindBar } from "@/features/chat/components/ChatFindBar";
import { isRunCopy } from "@/domain/chat/sessionPresentation";
import { SpacePill } from "@/features/chat/components/SpacePill";
import "@/features/chat/chat-reading.css";
import { bindChatInset } from "@/lib/navigation/chatLanding";
import {
  CHAT_BOTTOM_READER,
  clearChatBottom,
  writeChatBottom
} from "@/features/chat/lib/chatBottom";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import {
  SESSION_OWNER_KIND,
  SESSION_PRESENTATION_KIND,
  SESSION_PRESENTATION_ROLE
} from "@/lib/protocolValues/sessions";

function ChatHeader({ actions, title }: { actions?: ReactNode; title?: string | undefined }) {
  const sessionId = useStore((s) => s.currentSessionId);
  const sessions = useStore((s) => s.sessions);
  const agentRows = useStore((s) => s.backgroundAgents.rows);
  const spaceRecords = useStore((s) => s.spaces.recordsById);
  const {
    title: storedTitle,
    parentId,
    parentName,
    owner,
    space,
    label
  } = resolveChatHeader(sessionId, sessions, agentRows, spaceRecords);

  const shownTitle = title ?? storedTitle;
  const presentation = sessionById(sessions, sessionId)?.presentation;
  const spaceHome =
    space !== null &&
    presentation?.kind === SESSION_PRESENTATION_KIND.conversation &&
    presentation.role === SESSION_PRESENTATION_ROLE.space;
  const swapTitle = (
    <BlurSwap swapKey={shownTitle} className="max-w-full">
      <span className={spaceHome ? "sr-only" : "truncate"}>{shownTitle}</span>
    </BlurSwap>
  );
  const automations = automationsRemote.useValue();
  let crumbTarget: PreviewTarget | undefined;
  if (!owner) {
    crumbTarget = parentId ? { kind: "session", ref: parentId } : undefined;
  } else if (owner.kind === SESSION_OWNER_KIND.automation) {
    const ref = automationRefOf(automations, owner.id);
    crumbTarget = ref === undefined ? undefined : { kind: "automation", ref };
  } else if (owner.kind === SESSION_OWNER_KIND.task) {
    crumbTarget = { kind: "task", id: owner.id };
  } else {
    crumbTarget = { kind: "session", ref: owner.id };
  }
  const crumbName = owner?.name ?? parentName;
  const crumbPreview = usePreview(crumbTarget, { label: crumbName });

  const openOwner = () => {
    if (!owner) return parentId ? navigateToSession(parentId) : undefined;
    switch (owner.kind) {
      case SESSION_OWNER_KIND.task:
        return openTaskPeek(owner.id);
      case SESSION_OWNER_KIND.automation:
        return navigateToAutomations(owner.id);
      case SESSION_OWNER_KIND.session:
        return navigateToSession(owner.id);
      case SESSION_OWNER_KIND.space:
        return navigateToSpace(owner.id);
    }
  };

  return (
    <SurfaceHead
      back={
        owner || parentId ? (
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void openOwner()}
              className="board-chat__crumb shrink-0 max-w-[var(--crumb-measure)]"
              {...crumbPreview.triggerProps}
            >
              <span className="truncate">{crumbName}</span>
            </Button>
            {crumbPreview.card}
            <span className="shrink-0 text-muted select-none" aria-hidden>
              /
            </span>
          </>
        ) : undefined
      }
      title={swapTitle}
      titleText={spaceHome ? undefined : shownTitle}
      meta={label}
      actions={
        <>
          {actions}
          {space && <SpacePill spaceKey={space.key} name={space.name} />}
        </>
      }
    />
  );
}

export function Chat({
  headerTitle,
  hostStatus
}: {
  headerTitle?: string | undefined;
  hostStatus?: ReactNode;
} = {}): React.JSX.Element {
  const sessionId = useStore((s) => s.currentSessionId);
  const runCopy = useStore((s) => {
    const session = selectSettledSession(s);
    return session !== undefined && isRunCopy(session);
  });
  const draftId = useStore((s) => s.pendingNewChatDraftId);
  const empty = useStore(selectChatEmpty);
  useFocusWhen(
    sessionId === null,
    () => document.getElementById("message-input")?.focus({ preventScroll: true }),
    { restartOn: [draftId], beforePaint: true }
  );
  useConversationReadMarker(sessionId);
  useChatTriage();

  const bottomStackRef = useRef<HTMLDivElement>(null);
  useAfterLayout(() => {
    const el = bottomStackRef.current;
    if (!el) return;
    const host = el.closest<HTMLElement>(".board-chat") ?? document.documentElement;
    const stage = el.parentElement;
    const write = (name: string, value: string) => {
      if (host.style.getPropertyValue(name) !== value) host.style.setProperty(name, value);
    };
    const apply = () => {
      const bottom = `${el.getBoundingClientRect().height}px`;
      const stageHeight = stage ? `${stage.getBoundingClientRect().height}px` : null;
      writeChatBottom(host, bottom);
      if (stageHeight !== null) write("--chat-stage-h", stageHeight);
    };
    const unbind = bindChatInset({ element: el, apply });
    return () => {
      unbind();
      clearChatBottom(host);
      host.style.removeProperty("--chat-stage-h");
    };
  }, [sessionId]);

  const bottomStack = (
    <div
      ref={bottomStackRef}
      {...CHAT_BOTTOM_READER}
      className="board-chat__bottom-stack absolute bottom-0 left-0 right-0 z-[var(--z-popover)]"
    >
      {hostStatus}
      {sessionId && <ChatSyncStatus key={sessionId} sessionId={sessionId} />}
      <ChatLoadErrors />
      <TriageChip />
      <WorkflowReconcilers />
      <ConnectionBanner />
      {sessionId && runCopy ? (
        <>
          <ApprovalBanner />
          <RunCopyBar sessionId={sessionId} />
        </>
      ) : (
        <Composer />
      )}
    </div>
  );

  return (
    <SurfaceKindScope kind="bar">
      <ChatTerminalLayout sessionId={sessionId}>
        <div
          className="board-chat__stage relative flex w-full flex-col"
          data-empty={empty ? "true" : undefined}
        >
          <div className="relative z-[var(--z-sticky)] flex-none">
            <ChatHeader
              actions={
                <div className="arden-icon-row">
                  <BrowserPagesControl sessionId={sessionId} />
                </div>
              }
              title={headerTitle}
            />
          </div>
          <div className="board-chat__under">
            <div className="board-chat__body">
              <ChatFindBar sessionId={sessionId} />
              <div
                aria-hidden
                {...CHAT_BOTTOM_READER}
                className="board-chat__bottom-fade absolute left-0 right-0 bottom-0 pointer-events-none z-[var(--z-raised)]"
                style={{ height: "calc(var(--chat-bottom-h, 96px) + 24px)" }}
              />
              {sessionId ? (
                <ChatQuestions key={sessionId} sessionId={sessionId}>
                  <Messages />
                  {bottomStack}
                </ChatQuestions>
              ) : (
                <>
                  <Messages key="none" />
                  {bottomStack}
                </>
              )}
            </div>
          </div>
        </div>
      </ChatTerminalLayout>
    </SurfaceKindScope>
  );
}
