import { ROLE } from "@arden-hq/std/message-vocabulary";
import { UI_ROLE } from "@/stores/message-types";
import { CONTENT_LINE } from "@/components/ui/ListRow";
import { SurfaceHead } from "@/components/layout/Layout";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import { transcriptDisplayMeta } from "@/stores/transcript-display";
import { Fact, FactList } from "@/components/ui/FactList";
import { formatClock } from "@arden-hq/std/time";
import { isRunTerminalEvent, markdownWords } from "@arden-hq/protocol/chat";
import { sessionById } from "@/stores/session-sets";
import { useMemo, useRef, useState } from "react";
import { useStore } from "@/stores";
import { PeekSurface } from "@/components/workspace/PeekSurface";
import { Button } from "@/components/ui/Button";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { SlidersHorizontal, Maximize2 } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { isAgent } from "@/domain/activity/agent";
import { SideChatHeading } from "@/features/chat/components/SideChatHeading";
import { LiveTraceRowView } from "@/features/chat/components/LiveTraceRow";
import { DelegatedWorkRow } from "@/features/chat/components/DelegatedWorkRow";
import { ongoingTopLevelCall } from "@/features/chat/lib/workingLabel";
import { agentPeekState } from "@/components/domain/preview/agentPeekState";
import { compactingControl, type LiveFacts } from "@/domain/run/liveStatus";
import type { AgentChatPeekState, ChildChatDraftState } from "@/stores/peek-types";
import { getChatHistoryApi, type HistoryMessage } from "@/api/chat";
import { dismissChildChat } from "@/actions/child-chat";
import { isRunCopy } from "@/domain/chat/sessionPresentation";
import { useConversationReadMarker } from "@/features/chat/hooks/useConversationReadMarker";
import { navigateToMessage } from "@/actions/navigation";
import { resolveAgentChatPeekTitle } from "@/features/chat/lib/header";
import { forkedParentName } from "@/features/chat/lib/fork";
import { navigateToSession } from "@/actions/navigation";
import { selectSessionDocument } from "@/session-sync/document";
import { selectReadingMessage } from "@/session-sync/documentSelectors";
import { useSessionSync } from "@/session-sync/useSessionSync";
import { RunContextDisclosure } from "@/features/chat/components/RunContext";
import { loadedSkillNames } from "@/features/chat/components/loadedSkills";
import { useRunDetail } from "@/hooks/useRunDetail";
import { useScrollEngine } from "@/hooks/useScrollEngine";
import { Badge } from "@/components/ui/Badge";
import { useOnMount } from "@/lib/react/useOnMount";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { AgentChatPeekTranscript } from "@/features/chat/components/AgentChatPeekTranscript";
import { CHILD_CHAT_PHASE } from "@/stores/child-chat-draft";
import {
  PEEK_ROLE,
  SESSION_VIEW,
  agentChatTranscript,
  spawnTask,
  type AgentSessionView
} from "@/features/chat/lib/agentChatTranscript";
import { ComposerAttachments, ComposerFoot } from "@/components/layout/ComposerLayout";
import { X } from "@/components/icons";
import { ComposerField } from "@/components/ui/ComposerField";
import { InlineError } from "@/components/ui/InlineError";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { ActivityLane } from "@/features/chat/components/ActivityLane";
import { readAttachments } from "@/features/chat/lib/composerAttachments";
import { withAddedFiles } from "@/stores/composer-draft";
import {
  useAgentPeekComposer,
  type AgentPeekComposerState,
  type SideDraft
} from "@/features/chat/lib/useAgentPeekComposer";

type FetchedPrompt = { readonly sessionId: string; readonly prompt: string | null };

const emptyMessages: ReadonlyArray<HistoryMessage> = [];

function peekAriaLabel(childChat: boolean, title: string): string {
  if (childChat) return `Side chat: ${title}`;
  return title === "Agent" ? "Agent chat" : `Agent chat: ${title}`;
}

type PeekTarget =
  | { readonly kind: "agent"; readonly peek: AgentChatPeekState }
  | { readonly kind: "side"; readonly draft: Exclude<ChildChatDraftState, { phase: "closing" }> };

export function AgentChatPeek(): React.JSX.Element | null {
  const peek = useStore((s) => s.agentChatPeek);
  const side = useStore((s) => s.childChatDraft);
  useOnMount(() => {
    if (useStore.getState().childChatDraft?.phase === CHILD_CHAT_PHASE.closing) dismissChildChat();
  });
  if (peek) return <AgentChatPeekContent key={peek.sessionId} target={{ kind: "agent", peek }} />;
  if (side && side.phase !== CHILD_CHAT_PHASE.closing)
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
  const childChat = side?.sourceSessionId !== undefined;
  const { engine, attachScroller } = useScrollEngine();
  const { attachContent } = engine;
  const composer = useAgentPeekComposer({
    side,
    sessionId,
    childChat,
    follow: () => engine.follow({ motion: "instant" })
  });
  const { submittedText, sending, preparing } = composer;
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
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsAnchor = useRef<HTMLButtonElement>(null);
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
  const selection = sessionView.kind === SESSION_VIEW.ready ? sessionView.selection : undefined;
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
  const submitted = side?.phase === CHILD_CHAT_PHASE.sending ? side.submittedText : submittedText;
  const firstSendPending =
    side?.phase === CHILD_CHAT_PHASE.sending ||
    (side?.phase === CHILD_CHAT_PHASE.open &&
      submittedText !== undefined &&
      replies.length === 0 &&
      sessionView.kind !== SESSION_VIEW.failed);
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
          ? compactingControl(compaction?.type === "compaction_started")
          : resolvedRun.control,
      reading,
      work: ongoing !== null ? "tool" : "model",
      call: ongoing,
      thinking: reasoning !== undefined,
      answering
    } satisfies LiveFacts;
  }, [liveRunId, liveSteps, resolvedRun, reasoning, selection, reading, answering]);
  const liveActivity = useSessionLiveStatus({
    sessionId,
    runId: liveRunId ?? null,
    live: liveFacts
  });

  const showInChat = () => {
    if (!currentSessionId || !peek?.anchorMessageId) return;
    void navigateToMessage(currentSessionId, root?.sourceMessageId ?? peek?.anchorMessageId);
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
  const runId = selection?.history.runtime.active_run?.run_id ?? spawnItem?.childAgent?.childRunId;
  const runDetail = useRunDetail(runId);
  const displayedRun = runDetail?.run_id === runId ? runDetail : undefined;
  const loadedSkills = useMemo(
    () =>
      loadedSkillNames(
        replies.flatMap((reply) => (reply.role === PEEK_ROLE.assistant ? (reply.trace ?? []) : []))
      ),
    [replies]
  );
  const [fetchedPrompt, setFetchedPrompt] = useState<FetchedPrompt | null>(null);
  const needsFetchedPrompt =
    !disposable &&
    !spawnPrompt &&
    sessionView.kind === SESSION_VIEW.ready &&
    replies.length > 0 &&
    replies[0]?.role !== PEEK_ROLE.user;
  useAsyncWork(
    (signal) => {
      if (!needsFetchedPrompt || sessionId === null) return;
      if (fetchedPrompt?.sessionId === sessionId) return;
      return getChatHistoryApi({ sessionId, aroundSeq: 0, limit: 20 })
        .then((history) => {
          if (signal.aborted) return;
          const first = history.messages.find(
            (message) =>
              message.role === ROLE.interaction &&
              message.kind === "assignment" &&
              message.content.trim()
          );
          setFetchedPrompt({ sessionId, prompt: first?.content ?? null });
        })
        .catch(() => {
          if (!signal.aborted) setFetchedPrompt({ sessionId, prompt: null });
        });
    },
    [needsFetchedPrompt, sessionId, fetchedPrompt]
  );
  const pinnedPrompt =
    spawnPrompt ?? (fetchedPrompt?.sessionId === sessionId ? fetchedPrompt.prompt : null);
  const rootStamp = root?.turn?.startedAt ?? spawnItem?.startedAt ?? null;
  const rootTime = rootStamp ? formatClock(new Date(rootStamp)) : null;
  const rootPreview =
    root && !transcriptDisplayMeta(root).isCorrespondence ? markdownWords(root.content) : "";
  const sessions = useStore((s) => s.sessions);
  const peekSession = sessionById(sessions, sessionId);
  const fork = peekSession?.fork;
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
                sessionView.kind === SESSION_VIEW.ready && (
                  <DelegatedWorkRow sessionId={sessionId} />
                )
              )
            }
          >
            <AgentChatPeekTranscript
              sessionId={sessionId}
              childChat={childChat}
              replies={replies}
              shownReplies={shownReplies}
              submitted={submitted}
              pinnedPrompt={pinnedPrompt}
              firstSendPending={firstSendPending}
              liveStands={liveStands}
              preparing={preparing}
              sessionViewKind={sessionView.kind}
            />
          </ActivityLane>
        </EdgeScroll>
        {!readOnly && <AgentPeekComposer side={side} childChat={childChat} composer={composer} />}
      </PeekSurface>
    </div>
  );
}

function AgentPeekComposer({
  side,
  childChat,
  composer
}: {
  side: SideDraft | undefined;
  childChat: boolean;
  composer: AgentPeekComposerState;
}): React.JSX.Element {
  const {
    images,
    setImages,
    files,
    setFiles,
    retry,
    preparing,
    sending,
    sendError,
    setSendError,
    composerText,
    setDraft,
    send
  } = composer;
  return (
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
        value={side?.phase === CHILD_CHAT_PHASE.sending ? "" : composerText}
        onChange={(value) => {
          if (side?.phase === CHILD_CHAT_PHASE.editing)
            useStore.getState().setChildChatDraft({ ...side, text: value });
          else if (!preparing && retry === null) setDraft(value);
        }}
        onSubmit={send}
        placeholder={childChat ? "Message side chat…" : "Steer agent…"}
        ariaLabel={childChat ? "Message side chat" : "Steer agent"}
        busy={sending || side?.phase === CHILD_CHAT_PHASE.sending}
        autoFocus
        submitLabel={side?.phase === CHILD_CHAT_PHASE.retry ? "Retry side chat" : "Send"}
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
  );
}
