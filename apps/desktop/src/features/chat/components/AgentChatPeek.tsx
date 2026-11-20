import { INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary";
import { UI_ROLE } from "@/stores/types";
import { CONTENT_LINE } from "@/components/ui/ListRow";
import { SurfaceHead } from "@/components/layout/Layout";
import { ActivityLane } from "@/features/chat/components/ActivityLane";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import { transcriptDisplayMeta } from "@/stores/transcript-display";
import { CodeWell } from "@/components/ui/CodeWell";
import { Fact, FactList } from "@/components/ui/FactList";
import { formatClock } from "@arden-hq/std/time";
import { isRunTerminalEvent, markdownWords, splitLeadingJson } from "@arden-hq/protocol/chat";
import { sessionById } from "@/stores/session-sets";
import { Skeleton } from "@/components/ui/Skeleton";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "@/stores";
import { PeekSurface } from "@/components/workspace/PeekSurface";
import { Button } from "@/components/ui/Button";
import { ListState } from "@/components/layout/ListState";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { useMutationState } from "@/hooks/useMutationState";
import { InlineError } from "@/components/ui/InlineError";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { ComposerAttachments, ComposerFoot } from "@/components/layout/ComposerLayout";
import { ComposerField } from "@/components/ui/ComposerField";
import { AssistantProse } from "@/features/chat/components/AssistantProse";
import { ArrowLeft, SlidersHorizontal, Maximize2, X } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { AgentWork, SavedAgentWork } from "@/features/chat/components/AgentWork";
import { isAgent } from "@/domain/activity/agent";
import { withAttachedFiles } from "@/features/chat/lib/composerHelpers";
import { readAttachments } from "@/features/chat/lib/composerAttachments";
import { withAddedFiles, type AttachedFile } from "@/stores/composer-draft";
import { PeekUserContent } from "@/features/chat/components/PeekUserContent";
import { SideChatHeading } from "@/features/chat/components/SideChatHeading";
import { LiveTraceRowView } from "@/features/chat/components/LiveTraceRow";
import { DelegatedWorkRow } from "@/features/chat/components/DelegatedWorkRow";
import { ongoingTopLevelCall } from "@/features/chat/lib/workingLabel";
import { agentPeekState } from "@/components/domain/preview/agentPeekState";
import { foregroundRunControl, primaryRunActivity } from "@/domain/run/liveStatus";
import { isAnsweringMessage } from "@/features/chat/lib/foregroundRunStatus";
import type {
  ActivityItem,
  AgentChatPeekState,
  ChildChatDraftState,
  UiMessage,
  UiMessageImage
} from "@/stores/types";
import { getChatHistoryApi, type HistoryMessage } from "@/api/chat";
import { dismissChildChat, sendChildChatDraft } from "@/actions/child-chat";
import { sendSessionChatMessage } from "@/actions/session-chat";
import { isRunCopy } from "@/domain/chat/sessionPresentation";
import { isHiddenTranscriptMessage } from "@/domain/chat/messageVisibility";
import { useConversationReadMarker } from "@/features/chat/hooks/useConversationReadMarker";
import { navigateToMessage } from "@/actions/navigation";
import { resolveAgentChatPeekTitle } from "@/features/chat/lib/header";
import { forkedParentName } from "@/features/chat/lib/fork";
import { navigateToSession } from "@/actions/navigation";
import { selectSessionDocument, type SessionDocumentSelection } from "@/session-sync/document";
import { projectSessionSelectionUi } from "@/session-sync/uiProjection";
import { refreshSessionSync } from "@/session-sync/client";
import { selectReadingMessage } from "@/session-sync/documentSelectors";
import { useSessionSync } from "@/session-sync/useSessionSync";
import { RunContextDisclosure } from "@/features/chat/components/RunContext";
import { loadedSkillNames } from "@/features/chat/components/loadedSkills";
import { useRunDetail } from "@/hooks/useRunDetail";
import { useScrollEngine } from "@/hooks/useScrollEngine";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { Badge } from "@/components/ui/Badge";
import { WorkflowDelivery } from "@/features/chat/components/WorkflowWork";
import { EdgeScroll } from "@/components/ui/EdgeScroll";

const PEEK_ROLE = {
  user: UI_ROLE.user,
  assistant: UI_ROLE.assistant,
  error: UI_ROLE.error,
  workflow: "workflow"
} as const;

type AgentChatReply =
  | AgentChatTextReply
  | {
      id: string;
      role: typeof PEEK_ROLE.workflow;
      content: "";
      workflowRef: string;
    };

interface AgentChatTextReply {
  id: string;
  role: typeof PEEK_ROLE.user | typeof PEEK_ROLE.assistant | typeof PEEK_ROLE.error;
  content: string;
  streaming?: boolean;
  trace?: ActivityItem[] | undefined;
  savedTurnId?: string | undefined;
}

function agentChatTranscript(
  selection: SessionDocumentSelection,
  messages: ReadonlyArray<HistoryMessage>
): {
  readonly replies: AgentChatReply[];
  readonly answering: boolean;
  readonly reasoning: UiMessage | undefined;
} {
  const items = projectSessionSelectionUi(selection, { messages }).items;
  const out: AgentChatReply[] = [];
  let pendingTrace: ActivityItem[] = [];
  const savedTurns = new Set(
    (selection.history.turn_shells ?? [])
      .filter(
        (turn) =>
          turn.has_work &&
          turn.turn_id !== (selection.run.kind === "running" ? selection.run.turnId : null)
      )
      .map((turn) => turn.turn_id)
  );
  const flushPendingTrace = () => {
    if (pendingTrace.length === 0) return;
    const firstId = pendingTrace[0]?.id ?? "unknown";
    out.push({
      id: `trace-only:${firstId}`,
      role: PEEK_ROLE.assistant,
      content: "",
      trace: pendingTrace
    });
    pendingTrace = [];
  };
  for (const item of items) {
    const display = transcriptDisplayMeta(item);
    if (display.isCorrespondence) continue;
    if (item.role === UI_ROLE.user && item.sender?.from.source === INTERACTION_SOURCE.workflow) {
      flushPendingTrace();
      out.push({
        id: item.id,
        role: PEEK_ROLE.workflow,
        content: "",
        workflowRef: item.sender.from.id
      });
      continue;
    }
    if (item.role === UI_ROLE.error) {
      flushPendingTrace();
      out.push({ id: item.id, role: item.role, content: item.content });
      continue;
    }
    if (item.role === UI_ROLE.activity) {
      pendingTrace.push(...item.activity.items);
    }
    if (item.role !== UI_ROLE.user && item.role !== UI_ROLE.assistant) continue;
    if (
      isHiddenTranscriptMessage({
        role: item.role,
        content: item.content,
        hiddenPrompt: display.hiddenPrompt
      })
    ) {
      continue;
    }
    if (!item.content.trim()) continue;
    if (item.role === UI_ROLE.user) {
      flushPendingTrace();
      out.push({
        id: item.id,
        role: item.role,
        content: item.content
      });
      continue;
    }
    const trace = pendingTrace.length ? pendingTrace : undefined;
    pendingTrace = [];
    const savedTurnId = item.turnId && savedTurns.delete(item.turnId) ? item.turnId : undefined;
    out.push({
      id: item.id,
      role: item.role,
      content: item.content,
      trace,
      savedTurnId,
      streaming:
        selection.run.kind === "running" &&
        item.turnId === selection.run.turnId &&
        item.turn?.endedAt === null
    });
  }
  flushPendingTrace();
  for (const turnId of savedTurns)
    out.push({
      id: `saved-work:${turnId}`,
      role: PEEK_ROLE.assistant,
      content: "",
      savedTurnId: turnId
    });
  const current = items.findLast(
    (item) =>
      selection.run.kind === "running" &&
      item.turnId === selection.run.turnId &&
      (item.role === UI_ROLE.assistant ||
        item.role === UI_ROLE.activity ||
        item.role === UI_ROLE.reasoning ||
        item.role === UI_ROLE.user ||
        item.role === UI_ROLE.automation)
  );
  return {
    replies: out,
    answering: isAnsweringMessage(current),
    reasoning: current?.role === UI_ROLE.reasoning ? current : undefined
  };
}

type AgentSessionView =
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | { readonly kind: "ready"; readonly selection: SessionDocumentSelection };

function spawnTask(item: ActivityItem | null): string | null {
  if (!item) return null;
  try {
    const args: unknown = JSON.parse(item.args || "{}");
    if (args && typeof args === "object") {
      const task =
        (args as { task?: unknown; prompt?: unknown }).task ??
        (args as { prompt?: unknown }).prompt;
      if (typeof task === "string" && task.trim()) return task;
    }
  } catch {}
  return item.target || null;
}

const looksLikeJson = (content: string): boolean => {
  const leading = splitLeadingJson(content);
  return leading !== null && leading.rest.trim() === "";
};

const emptyMessages: ReadonlyArray<HistoryMessage> = [];

function peekAriaLabel(childChat: boolean, title: string): string {
  if (childChat) return `Side chat: ${title}`;
  return title === "Agent" ? "Agent chat" : `Agent chat: ${title}`;
}

type PeekTarget =
  | { readonly kind: "agent"; readonly peek: AgentChatPeekState }
  | { readonly kind: "side"; readonly draft: Exclude<ChildChatDraftState, { phase: "closing" }> };

export function AgentChatPeek() {
  const peek = useStore((s) => s.agentChatPeek);
  const side = useStore((s) => s.childChatDraft);
  useEffect(() => {
    if (useStore.getState().childChatDraft?.phase === "closing") dismissChildChat();
  }, []);
  if (peek) return <AgentChatPeekContent key={peek.sessionId} target={{ kind: "agent", peek }} />;
  if (side && side.phase !== "closing")
    return <AgentChatPeekContent key={side.requestId} target={{ kind: "side", draft: side }} />;
  return null;
}

function AgentChatPeekContent({ target }: { target: PeekTarget }) {
  const setAgentChatPeek = useStore((s) => s.setAgentChatPeek);
  const side = target.kind === "side" ? target.draft : undefined;
  const peek = target.kind === "agent" ? target.peek : undefined;
  const disposable = side !== undefined;
  const sessionId =
    target.kind === "agent" ? target.peek.sessionId : (target.draft.sessionId ?? null);
  const sync = useSessionSync({ sessionId });
  const sessionView = useMemo<AgentSessionView>(() => {
    if (sync?.projection.kind === "authoritative")
      return { kind: "ready", selection: selectSessionDocument(sync.projection.document) };
    return sync?.phase === "failed" ? { kind: "failed" } : { kind: "loading" };
  }, [sync]);
  const currentSessionId = useStore((s) => s.currentSessionId);
  const root = useStore((s) =>
    peek?.anchorMessageId ? s.messages.get(peek?.anchorMessageId) : undefined
  );
  const [draft, setDraft] = useState("");
  const [submittedText, setSubmittedText] = useState<string>();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsAnchor = useRef<HTMLButtonElement>(null);
  const preparing = side !== undefined && side.phase !== "open";
  const [images, setImages] = useState<UiMessageImage[]>([]);
  const [files, setFiles] = useState<AttachedFile[]>([]);
  const sendState = useMutationState();
  const sending = sendState.busy;
  const [retry, setRetry] = useState<{
    readonly clientId: string;
    readonly displayText: string;
    readonly payload: string;
    readonly images: UiMessageImage[];
    readonly approvalMode: ChatApprovalMode | undefined;
  } | null>(null);
  const composerText = preparing ? side.text : (retry?.displayText ?? draft);
  const { error: sendError, fail: setSendError } = sendState;
  const close = () => {
    if (!disposable) {
      setAgentChatPeek(null);
      return;
    }
    dismissChildChat();
  };

  const storedTitle = useStore((s) =>
    sessionId === null
      ? "Side chat"
      : resolveAgentChatPeekTitle(sessionId, s.sessions, s.backgroundAgents.rows)
  );
  const paneTitle = disposable ? "Side chat" : storedTitle;
  const sideSource = side?.sourceSessionId;
  const selection = sessionView.kind === "ready" ? sessionView.selection : undefined;
  const messages = selection?.messages ?? emptyMessages;
  const running = selection?.run.kind === "running";
  const terminalEventKey = useMemo(() => {
    let key: string | undefined;
    for (const event of selection?.semanticEvents ?? []) {
      if (isRunTerminalEvent(event)) key = `${event.type}:${event.run_id}`;
    }
    return key;
  }, [selection?.semanticEvents]);
  useConversationReadMarker(sessionId, terminalEventKey);
  const { replies, answering, reasoning } = useMemo(
    () =>
      selection === undefined
        ? { replies: [], answering: false, reasoning: undefined }
        : agentChatTranscript(selection, messages),
    [messages, selection]
  );
  const reading = selection !== undefined && selectReadingMessage(selection);
  const lastReply = replies[replies.length - 1];
  const resolvedRun = useMemo(() => agentPeekState(selection, undefined), [selection]);
  const submitted = side?.phase === "sending" ? side.submittedText : submittedText;
  const firstSendPending =
    side?.phase === "sending" ||
    (side?.phase === "open" &&
      submittedText !== undefined &&
      replies.length === 0 &&
      sessionView.kind !== "failed");
  const liveStands = firstSendPending || sending || running;
  const liveSegment =
    liveStands && lastReply?.role === PEEK_ROLE.assistant && !lastReply.content.trim()
      ? lastReply
      : undefined;
  const liveSteps = useMemo(() => liveSegment?.trace ?? [], [liveSegment]);
  const shownReplies = replies.filter((reply) => reply !== liveSegment);
  const liveRunId =
    sync?.phase === "live" && selection?.run.kind === "running" ? selection.run.runId : undefined;
  const liveFacts = useMemo(() => {
    const ongoing = ongoingTopLevelCall(liveSteps);
    const compaction = selection?.semanticEvents.findLast(
      (event) =>
        (event.type === "compaction_started" || event.type === "compaction_finished") &&
        event.run_id === liveRunId
    );
    return {
      control:
        resolvedRun.control.kind === "none"
          ? foregroundRunControl({ compacting: compaction?.type === "compaction_started" })
          : resolvedRun.control,
      reading,
      work: ongoing !== null ? "tool" : "model",
      call: ongoing,
      thinking: reasoning !== undefined,
      answering
    } satisfies Omit<Parameters<typeof primaryRunActivity>[0], "purpose">;
  }, [liveRunId, liveSteps, resolvedRun, reasoning, selection, reading, answering]);
  const liveActivity = useSessionLiveStatus({
    sessionId,
    runId: liveRunId ?? null,
    live: liveFacts
  });

  const { engine, attachScroller } = useScrollEngine();
  const { attachContent } = engine;

  const showInChat = () => {
    if (!currentSessionId || !peek?.anchorMessageId) return;
    void navigateToMessage(currentSessionId, root?.sourceMessageId ?? peek?.anchorMessageId);
  };

  const send = () => {
    if (!composerText.trim() || sending || side?.phase === "sending") return;
    engine.follow({ motion: "instant" });
    if (preparing) {
      setSubmittedText(composerText.trim());
      setSendError(null);
      void sendChildChatDraft().catch((error) =>
        setSendError(reportActionFailure("Start side chat", error))
      );
      return;
    }
    if (sessionId === null) return;
    const text = retry?.payload ?? withAttachedFiles(draft.trim(), files);
    const pendingImages = retry?.images ?? images;
    const clientId = retry?.clientId ?? crypto.randomUUID();
    const approvalMode: ChatApprovalMode | undefined = childChat ? "ask" : retry?.approvalMode;
    const options = {
      clientId,
      ...(approvalMode === undefined ? {} : { approvalMode }),
      images: pendingImages
    };
    void sendState.run(
      async () => {
        try {
          await sendSessionChatMessage(sessionId, text, options);
        } catch (error) {
          setRetry(
            (current) =>
              current ?? {
                clientId,
                displayText: draft,
                payload: text,
                images: pendingImages,
                approvalMode
              }
          );
          throw error;
        }
        refreshSessionSync({ sessionId });
        setDraft("");
        setImages([]);
        setFiles([]);
        setRetry(null);
      },
      (error) =>
        `Couldn’t send this message. ${reportActionFailure("send chat message", error, {
          context: { sessionId },
          refused: "The agent may have finished."
        })} Your text is still here.`
    );
  };

  const spawnItem = useMemo(() => {
    if (root?.role !== UI_ROLE.activity || !sessionId) return null;
    return (
      root.activity.items
        .filter(isAgent)
        .find((item) => item.childAgent?.childSessionId === sessionId) ?? null
    );
  }, [root, sessionId]);
  const spawnPrompt = useMemo(() => spawnTask(spawnItem), [spawnItem]);
  const runId =
    peek?.runId ??
    selection?.history.runtime.active_run?.run_id ??
    spawnItem?.childAgent?.childRunId;
  const runDetail = useRunDetail(runId);
  const displayedRun = runDetail?.run_id === runId ? runDetail : undefined;
  const loadedSkills = useMemo(
    () =>
      loadedSkillNames(
        replies.flatMap((reply) => (reply.role === PEEK_ROLE.assistant ? (reply.trace ?? []) : []))
      ),
    [replies]
  );
  const [fetchedPrompt, setFetchedPrompt] = useState<{
    sessionId: string;
    prompt: string | null;
  } | null>(null);
  const needsFetchedPrompt =
    !disposable &&
    !spawnPrompt &&
    sessionView.kind === "ready" &&
    replies.length > 0 &&
    replies[0]?.role !== PEEK_ROLE.user;
  useEffect(() => {
    if (!needsFetchedPrompt || sessionId === null) return;
    if (fetchedPrompt?.sessionId === sessionId) return;
    let active = true;
    getChatHistoryApi({ sessionId, aroundSeq: 0, limit: 20 })
      .then((history) => {
        if (!active) return;
        const first = history.messages.find(
          (message) =>
            message.role === ROLE.interaction &&
            message.kind === "assignment" &&
            message.content.trim()
        );
        setFetchedPrompt({ sessionId, prompt: first?.content ?? null });
      })
      .catch(() => {
        if (active) setFetchedPrompt({ sessionId, prompt: null });
      });
    return () => {
      active = false;
    };
  }, [needsFetchedPrompt, sessionId, fetchedPrompt]);
  const pinnedPrompt =
    spawnPrompt ?? (fetchedPrompt?.sessionId === sessionId ? fetchedPrompt.prompt : null);
  const rootStamp = root?.turn?.startedAt ?? spawnItem?.startedAt ?? null;
  const rootTime = rootStamp ? formatClock(new Date(rootStamp)) : null;
  const rootPreview =
    root && !transcriptDisplayMeta(root).isCorrespondence ? markdownWords(root.content) : "";
  const sessions = useStore((s) => s.sessions);
  const peekSession = sessionById(sessions, sessionId);
  const fork = peekSession?.fork;
  const childChat = sideSource !== undefined;
  const forkParentId = peekSession?.parent_session_id;
  const readOnly = peekSession !== undefined && isRunCopy(peekSession);
  const stripPreview = rootPreview || `Started an agent, ${paneTitle}`;

  const runDetails = (
    <>
      {displayedRun && (displayedRun.model_id || displayedRun.reasoning_effort) && (
        <FactList kind="line">
          <Fact label="Model">{displayedRun.model_id ?? "Unknown"}</Fact>
          <Fact label="Reasoning">{displayedRun.reasoning_effort ?? "Default"}</Fact>
        </FactList>
      )}
      <RunContextDisclosure
        skills={loadedSkills}
        sources={displayedRun?.local_instructions ?? []}
        className="agent-chat-peek__context"
      />
    </>
  );

  return (
    <div className="contents">
      <PeekSurface
        open
        onClose={close}
        ariaLabel={peekAriaLabel(childChat, paneTitle)}
        layer="agent-chat-peek"
        className="agent-chat-peek absolute"
        style={{ width: "var(--peek-width)" }}
      >
        <SurfaceHead
          back={
            peek?.returnTo ? (
              <Button
                iconOnly
                aria-label="Back to parent agent"
                title="Back to parent agent"
                onClick={() => setAgentChatPeek(peek?.returnTo ?? null)}
              >
                <ArrowLeft size={ICON.SM} />
              </Button>
            ) : undefined
          }
          title={
            sideSource !== undefined ? <SideChatHeading sourceSessionId={sideSource} /> : paneTitle
          }
          titleText={sideSource !== undefined ? undefined : paneTitle}
          actions={
            <>
              {childChat && (
                <>
                  <Button
                    iconOnly
                    ref={detailsAnchor}
                    disabled={preparing}
                    aria-expanded={detailsOpen}
                    aria-label="Chat details"
                    title="Chat details"
                    onClick={() => setDetailsOpen(!detailsOpen)}
                  >
                    <SlidersHorizontal size={ICON.SM} />
                  </Button>
                  <AnchoredPopover
                    anchor={detailsAnchor}
                    open={detailsOpen}
                    onClose={() => setDetailsOpen(false)}
                    variant="popover"
                    ariaLabel="Chat details"
                    padding="default"
                  >
                    {runDetails}
                  </AnchoredPopover>
                </>
              )}
              {!disposable && sessionId !== null && (
                <Button
                  iconOnly
                  aria-label="Expand agent chat"
                  title="Expand agent chat"
                  onClick={() => void navigateToSession(sessionId)}
                >
                  <Maximize2 size={ICON.SM} />
                </Button>
              )}
            </>
          }
          onClose={close}
          closeLabel="Close agent chat"
        />
        {!childChat && (
          <div className={`agent-chat-peek__details ${CONTENT_LINE}`}>{runDetails}</div>
        )}
        {root && !childChat && (
          <div className="agent-chat-peek__root shrink-0">
            {rootTime && <span className="agent-chat-peek__root-time">{rootTime}</span>}
            {!childChat && fork && forkParentId && (
              <>
                <Badge tone="accent">Forked</Badge>
                <span className="agent-chat-peek__root-text">
                  from <em>{forkedParentName(sessions, forkParentId)}</em>
                </span>
              </>
            )}
            {!childChat && !(fork && forkParentId) && (
              <span className="agent-chat-peek__root-text">{stripPreview}</span>
            )}
            {root && (
              <button type="button" className="agent-chat-peek__jump" onClick={showInChat}>
                Show in chat
              </button>
            )}
          </div>
        )}
        <EdgeScroll
          className="agent-chat-peek__scroll flex-1 min-h-0 overflow-y-auto"
          ref={attachScroller}
        >
          <ActivityLane
            ref={attachContent}
            className="agent-chat-peek__messages flex flex-col"
            line="surface"
            activity={
              liveStands && (firstSendPending || sending || liveActivity.visible) ? (
                <LiveTraceRowView
                  connected={sync?.phase === "live"}
                  readout={liveActivity.readout}
                />
              ) : (
                !running &&
                sessionView.kind === "ready" && <DelegatedWorkRow sessionId={sessionId} />
              )
            }
          >
            {firstSendPending && replies.length === 0 && submitted && (
              <div className="board-user agent-chat-peek__reply" data-role="user">
                <PeekUserContent content={submitted} />
              </div>
            )}
            {pinnedPrompt && replies[0]?.role !== PEEK_ROLE.user && (
              <div className="board-user agent-chat-peek__reply" data-role="user">
                <PeekUserContent content={pinnedPrompt} kind="brief" />
              </div>
            )}
            {shownReplies.map((reply) => {
              if (reply.role === PEEK_ROLE.workflow)
                return sessionId !== null && reply.workflowRef ? (
                  <WorkflowDelivery
                    key={`${sessionId}:${reply.id}`}
                    workflowRef={reply.workflowRef}
                    sessionId={sessionId}
                  />
                ) : null;
              if (reply.role === PEEK_ROLE.error)
                return <InlineError key={reply.id}>{reply.content}</InlineError>;
              return reply.role === UI_ROLE.assistant ? (
                <div
                  key={reply.id}
                  data-scroll-key={reply.id}
                  className="board-assistant agent-chat-peek__reply"
                  data-role="assistant"
                >
                  {reply.content.trim() &&
                    (looksLikeJson(reply.content) ? (
                      <CodeWell>{reply.content.trim()}</CodeWell>
                    ) : (
                      <AssistantProse
                        content={reply.content}
                        messageId={reply.id}
                        sessionId={sessionId}
                        streaming={reply.streaming === true}
                        beingFixed={false}
                      />
                    ))}
                  {reply.savedTurnId && sessionId !== null && (
                    <SavedAgentWork
                      key={reply.savedTurnId}
                      sessionId={sessionId}
                      turnId={reply.savedTurnId}
                    />
                  )}
                  {reply.trace && <AgentWork steps={reply.trace} sessionId={sessionId} />}
                </div>
              ) : (
                <div
                  key={reply.id}
                  data-scroll-key={reply.id}
                  className="board-user agent-chat-peek__reply"
                  data-role="user"
                >
                  <PeekUserContent
                    content={reply.content}
                    kind={!childChat && reply === replies[0] ? "brief" : "steer"}
                  />
                </div>
              );
            })}
            {replies.length === 0 &&
              !liveStands &&
              !preparing &&
              sessionView.kind === "loading" && <Skeleton height="4rem" />}
            {replies.length === 0 && !liveStands && !preparing && sessionView.kind === "failed" && (
              <InlineError>Couldn’t load replies.</InlineError>
            )}
            {replies.length === 0 && !liveStands && !preparing && sessionView.kind === "ready" && (
              <ListState>
                <EmptyLine>No replies yet.</EmptyLine>
              </ListState>
            )}
          </ActivityLane>
        </EdgeScroll>
        {!readOnly && (
          <ComposerFoot>
            {sendError && <InlineError>{sendError}</InlineError>}
            {(images.length > 0 || files.length > 0) && (
              <ComposerAttachments>
                {images.map((_image, index) => (
                  <button
                    key={index}
                    type="button"
                    className="agent-chat-peek__attachment"
                    title="Remove image"
                    disabled={retry !== null}
                    onClick={() => setImages((current) => current.filter((_, i) => i !== index))}
                  >
                    Image {index + 1} <X size={ICON.XS} aria-hidden />
                  </button>
                ))}
                {files.map((file) => (
                  <button
                    key={file.path}
                    type="button"
                    className="agent-chat-peek__attachment"
                    title={file.path}
                    aria-label={`Remove attached file ${file.name}`}
                    disabled={retry !== null}
                    onClick={() =>
                      setFiles((current) => current.filter((held) => held.path !== file.path))
                    }
                  >
                    <span className="max-w-[24ch] truncate">{file.name}</span>
                    <X size={ICON.XS} aria-hidden />
                  </button>
                ))}
              </ComposerAttachments>
            )}
            <ComposerField
              layout="inline"
              value={side?.phase === "sending" ? "" : composerText}
              onChange={(value) => {
                if (side?.phase === "editing")
                  useStore.getState().setChildChatDraft({ ...side, text: value });
                else if (!preparing && retry === null) setDraft(value);
              }}
              onSubmit={send}
              placeholder={childChat ? "Message side chat…" : "Steer agent…"}
              ariaLabel={childChat ? "Message side chat" : "Steer agent"}
              busy={sending || side?.phase === "sending"}
              autoFocus
              submitLabel={side?.phase === "retry" ? "Retry side chat" : "Send"}
              attach={{
                disabled: preparing || retry !== null,
                label: "Attach files",
                onFiles: (picked: File[]) => {
                  void readAttachments(picked).then((read) => {
                    setImages((current) => [...current, ...read.images]);
                    setFiles((current) => withAddedFiles(current, read.files));
                    setSendError(read.failure ?? null);
                  });
                }
              }}
            />
          </ComposerFoot>
        )}
      </PeekSurface>
    </div>
  );
}
