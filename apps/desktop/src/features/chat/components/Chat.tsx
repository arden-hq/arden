import { Fragment, use, useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { createStore, type StoreApi } from "zustand";
import { navigateToAutomations, navigateToSession, navigateToSpace } from "@/actions/navigation";
import { continueRunInChat } from "@/actions/sessions";
import { usePreview } from "@/components/domain/preview/usePreview";
import type { PreviewTarget } from "@/components/domain/preview/previewTarget";
import { SpaceName } from "@/components/domain/space-mark/SpaceName";
import { SurfaceHead } from "@/components/layout/Layout";
import { SurfaceKindScope } from "@/components/layout/SurfaceKind";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { HeadTrigger, TriggerText } from "@/components/ui/HeadTrigger";
import { InlineError } from "@/components/ui/InlineError";
import { StatusMark } from "@/components/ui/StatusMark";
import { Tooltip } from "@/components/ui/Tooltip";
import { automationRefOf } from "@/domain/automation/automationRef";
import { isRunCopy } from "@/domain/chat/sessionPresentation";
import { byState, isHeaderActiveTaskState, stateOf } from "@/domain/work/workState";
import { BrowserPagesControl } from "@/features/chat/browser/BrowserPagesControl";
import { ApprovalBanner } from "@/features/chat/components/ApprovalBanner";
import { ChatFindBar } from "@/features/chat/components/ChatFindBar";
import { ChatLoadErrors, ChatQuestions } from "@/features/chat/components/ChatQuestions";
import { ChatWork, type ChatWorkState } from "@/features/chat/components/chatQuestionHooks";
import { Composer } from "@/features/chat/components/Composer";
import { CHAT_BOTTOM_READER } from "@/components/ui/chatBottomReader";
import { Messages } from "@/features/chat/components/Messages";
import { QuestionDock } from "@/features/chat/components/QuestionDock";
import { ConnectionBanner, TriageChip } from "@/features/chat/components/TriageChip";
import { useConversationReadMarker } from "@/features/chat/hooks/useChatTranscript";
import { clearChatBottom, clearChatDock, writeChatBottom } from "@/features/chat/lib/messageShared";
import { selectChatEmpty } from "@/features/chat/lib/emptyChat";
import { resolveChatHeader } from "@/features/chat/lib/header";
import { ChatTerminalLayout } from "@/features/chat/terminal/ChatTerminalLayout";
import { useChatTriage } from "@/hooks/useChatTriage";
import { useReconciledWorkflowTrace } from "@/hooks/useDurableWorkflow";
import { useTruncated } from "@/hooks/useTruncated";
import { serviceBridge } from "@/lib/desktop/bridge";
import { serviceLifecycle } from "@/lib/desktop/serviceLifecycle";
import { useHeldForOutage } from "@/lib/desktop/serviceScreen";
import { bindChatInset } from "@/lib/navigation/chatLanding";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useDenseArray } from "@/lib/react/useDenseArray";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { retrySessionSync } from "@/session-sync/client";
import { useSessionSync } from "@/session-sync/useSessionSync";
import { useStore } from "@/stores";
import { automationsRemote } from "@/stores/server-lists";
import { selectSettledSession, sessionById } from "@/stores/session-sets";
import { openSpacePanel, toggleSpacePanel, useSpacePanelStore } from "@/stores/space-panel";
import { openTaskPeek, useTaskPage, useTaskStore } from "@/stores/tasks";
import {
  isLiveWorkflowRun,
  workflowRunsFromMessages,
  type PeekWorkflowRun
} from "@/stores/workflow-trace";

function SpaceTasksPill({ spaceKey }: { spaceKey: string }) {
  const { page } = useTaskPage({ spaceId: spaceKey });
  const peekId = useTaskStore((state) => state.peekId);
  const active = useMemo(
    () =>
      (page?.items ?? [])
        .filter((item) => isHeaderActiveTaskState(stateOf(item)))
        .toSorted(byState),
    [page]
  );
  if (active.length === 0) return null;
  const needs = active.filter((item) => stateOf(item) === "needs_you");
  const sole = active.length === 1 ? active[0] : undefined;
  let label = `${active.length} ${active.length === 1 ? "Task" : "Tasks"}`;
  let tone: "accent" | "warn" = "accent";
  if (needs.length > 0) {
    label = `${needs.length} asking`;
    tone = "warn";
  }
  const open = sole !== undefined && peekId === sole.item_id;
  return (
    <HeadTrigger
      data-tour="tasks-pill"
      aria-label={sole ? `Open Task: ${sole.text}` : `${label} in this Space`}
      active={open}
      lead={<StatusMark kind="dot" tone={tone} />}
      onClick={() => {
        if (sole) openTaskPeek(sole.item_id, sole);
        else openSpacePanel(spaceKey);
      }}
    >
      <TriggerText swapKey={label}>{label}</TriggerText>
    </HeadTrigger>
  );
}

function SpacePill({ spaceKey, name }: { spaceKey: string; name: string }) {
  const shownName = useStore((s) => s.spaces.detailByKey[spaceKey]?.title) ?? name;
  const open = useSpacePanelStore((state) => state.spaceKey === spaceKey);
  const [textRef, truncated] = useTruncated<HTMLSpanElement>(shownName);
  return (
    <Tooltip label={shownName} disabled={!truncated || open}>
      <HeadTrigger
        data-tour="space-pill"
        aria-label={`${shownName} Space`}
        aria-haspopup="dialog"
        aria-expanded={open}
        active={open}
        onClick={() => toggleSpacePanel(spaceKey)}
      >
        <SpaceName spaceKey={spaceKey} textRef={textRef}>
          {shownName}
        </SpaceName>
      </HeadTrigger>
    </Tooltip>
  );
}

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
    space !== null && presentation?.kind === "conversation" && presentation.role === "space";
  const automations = automationsRemote.useValue();
  let crumbTarget: PreviewTarget | undefined;
  if (!owner) {
    crumbTarget = parentId ? { kind: "session", ref: parentId } : undefined;
  } else if (owner.kind === "automation") {
    const ref = automationRefOf(automations, owner.id);
    crumbTarget = ref === undefined ? undefined : { kind: "automation", ref };
  } else if (owner.kind === "task") {
    crumbTarget = { kind: "task", task: { item_id: owner.id } };
  } else {
    crumbTarget = { kind: "session", ref: owner.id };
  }
  const crumbName = owner?.name ?? parentName;
  const crumbPreview = usePreview(crumbTarget, { label: crumbName });

  const openOwner = () => {
    if (!owner) return parentId ? navigateToSession(parentId) : undefined;
    switch (owner.kind) {
      case "task":
        return openTaskPeek(owner.id);
      case "automation":
        return navigateToAutomations(owner.id);
      case "session":
        return navigateToSession(owner.id);
      case "space":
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
      title={
        <BlurSwap swapKey={shownTitle} className="max-w-full">
          <span className={spaceHome ? "sr-only" : "truncate"}>{shownTitle}</span>
        </BlurSwap>
      }
      titleText={spaceHome ? undefined : shownTitle}
      meta={label}
      actions={
        <>
          {actions}
          {space && <SpaceTasksPill spaceKey={space.key} />}
          {space && <SpacePill spaceKey={space.key} name={space.name} />}
        </>
      }
    />
  );
}

function ChatSyncStatus({ sessionId }: { readonly sessionId: string }) {
  const sync = useSessionSync({ sessionId });
  const retryAfterOutage = useCallback(() => retrySessionSync({ sessionId }), [sessionId]);
  const held = useHeldForOutage({ failed: sync?.phase === "failed", retry: retryAfterOutage });
  if (held || sync?.phase !== "failed") return null;
  const invalid =
    sync.failure.reason === "protocol" ||
    sync.failure.reason === "projection" ||
    sync.failure.reason === "http";
  const retry = () => {
    if (serviceLifecycle.getSnapshot()?.status === "failed") {
      void serviceBridge()
        .restart()
        .catch((error: unknown) => console.error("[arden] Local service retry failed", error));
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

function WorkflowRunReconciler({ run, sessionId }: { run: PeekWorkflowRun; sessionId: string }) {
  useReconciledWorkflowTrace(run, sessionId, { pollIntervalMs: 30_000 });
  return null;
}

function WorkflowReconcilers() {
  const sessionId = useStore((s) => s.currentSessionId);
  const workflowRuns = useStore(useDenseArray((s) => workflowRunsFromMessages(s.messages)));
  const liveRuns = useMemo(() => workflowRuns.filter(isLiveWorkflowRun), [workflowRuns]);
  if (sessionId === null) return null;
  return liveRuns.map((run) => (
    <WorkflowRunReconciler key={run.workflowRef} run={run} sessionId={sessionId} />
  ));
}

function RunCopyBar({ sessionId }: { sessionId: string }) {
  const [state, setState] = useState<"failed" | "idle" | "continuing">("idle");
  const continueIt = () => {
    setState("continuing");
    continueRunInChat(sessionId).then(
      () => setState("idle"),
      () => setState("failed")
    );
  };
  return (
    <div className="reading-column pb-4">
      <div className="flex items-center justify-between gap-3 rounded-card bg-surface-soft py-2 pr-2 pl-4 text-fixed-label leading-[calc(1.25/0.875)] text-ink-soft">
        {state === "failed" ? (
          <InlineError className="min-w-0 truncate">
            Couldn’t continue it in a chat. The run may still be working.
          </InlineError>
        ) : (
          <span className="min-w-0 truncate">Read-only copy of this run.</span>
        )}
        <Button size="sm" disabled={state === "continuing"} onClick={continueIt}>
          Continue in a chat
        </Button>
      </div>
    </div>
  );
}

function ChatWorkRelay({ target }: { readonly target: StoreApi<ChatWorkState | null> }) {
  const source = use(ChatWork);
  useAfterLayout(() => {
    if (source === null) return;
    target.setState(source.getState(), true);
    const unsubscribe = source.subscribe((work) => target.setState(work, true));
    return () => {
      unsubscribe();
      target.setState(null, true);
    };
  }, [source, target]);
  return null;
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
  const [work] = useState(() => createStore<ChatWorkState | null>(() => null));
  useAfterLayout(() => {
    const el = bottomStackRef.current;
    if (!el) return;
    const host = el.closest<HTMLElement>(".board-chat") ?? document.documentElement;
    const stage = el.parentElement;
    const write = (name: string, value: string): boolean => {
      if (host.style.getPropertyValue(name) === value) return false;
      host.style.setProperty(name, value);
      return true;
    };
    const targetBottomHeight = (): number => {
      let height = el.getBoundingClientRect().height;
      for (const glide of el.querySelectorAll<HTMLElement>(".height-glide")) {
        const inner = glide.firstElementChild;
        if (inner instanceof HTMLElement) {
          height += inner.getBoundingClientRect().height - glide.getBoundingClientRect().height;
        }
      }
      return Math.max(0, Math.round(height * 10) / 10);
    };
    const apply = (): boolean => {
      const bottomHeight = targetBottomHeight();
      const stageHeight = stage ? stage.getBoundingClientRect().height : undefined;
      const bottomChanged = writeChatBottom(host, `${bottomHeight}px`);
      const stageChanged =
        stageHeight !== undefined ? write("--chat-stage-h", `${stageHeight}px`) : false;
      return bottomChanged || stageChanged;
    };
    const unbind = bindChatInset({ element: el, apply });
    return () => {
      unbind();
      clearChatBottom(host);
      clearChatDock(host);
      host.style.removeProperty("--chat-stage-h");
    };
  }, []);

  const bottomStack = (
    <div
      ref={bottomStackRef}
      {...CHAT_BOTTOM_READER}
      className="board-chat__bottom-stack absolute bottom-0 left-0 right-0 z-[var(--z-popover)]"
    >
      {sessionId && !runCopy && (
        <QuestionDock key={`questions:${sessionId}`} sessionId={sessionId} />
      )}
      {hostStatus}
      {sessionId && <ChatSyncStatus key={`sync:${sessionId}`} sessionId={sessionId} />}
      <ChatLoadErrors />
      <TriageChip />
      <WorkflowReconcilers />
      <ConnectionBanner />
      {sessionId && runCopy ? (
        <Fragment key={`run-copy:${sessionId}`}>
          <ApprovalBanner />
          <RunCopyBar sessionId={sessionId} />
        </Fragment>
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
              {sessionId ? (
                <ChatQuestions key={sessionId} sessionId={sessionId}>
                  <Messages />
                  <ChatWorkRelay target={work} />
                </ChatQuestions>
              ) : (
                <Messages key="none" />
              )}
              <ChatWork value={work}>{bottomStack}</ChatWork>
            </div>
          </div>
        </div>
      </ChatTerminalLayout>
    </SurfaceKindScope>
  );
}
