import { useMemo, useRef, useState } from "react";
import {
  HISTORY_WINDOW,
  RUNTIME_RUN,
  isRunTerminalEvent,
  markdownWords,
  splitAttachedFiles,
  type ChatApprovalMode
} from "@arden-hq/protocol/chat";
import { RUN_MODEL, RUN_REASONING, type RunLocalInstructionSource } from "@arden-hq/protocol/runs";
import { SESSION_FORK, SESSION_PARENT } from "@arden-hq/protocol/sessions";
import { TOOL_DISPLAY_ROW } from "@arden-hq/protocol/tools";
import { parseCallArgs } from "@arden-hq/protocol/views";
import { INTERACTION_KIND, ROLE } from "@arden-hq/std/message-vocabulary";
import { formatClock } from "@arden-hq/std/time";
import { dismissChildChat, sendChildChatDraft } from "@/actions/child-chat";
import { navigateToMessage, navigateToSession } from "@/actions/navigation";
import { sendSessionChatMessage } from "@/actions/session-chat";
import { loadTurnWorkPage } from "@/actions/turnWork";
import { getChatHistoryApi, pageBefore, type HistoryMessage } from "@/api/chat";
import { agentPeekState } from "@/components/domain/preview/agentPeekState";
import { usePreview } from "@/components/domain/preview/usePreview";
import { Maximize2, SlidersHorizontal } from "@/components/icons";
import { ChatSourceContext } from "@/components/layout/ChatSourceContext";
import { ComposerAttachments, ComposerFoot } from "@/components/layout/ComposerLayout";
import { SurfaceHead } from "@/components/layout/Layout";
import { ListState } from "@/components/layout/ListState";
import { Bubble, MessageContent } from "@/components/layout/MessageContent";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { Button } from "@/components/ui/Button";
import { ClampedText } from "@/components/ui/ClampedText";
import { CloseButton } from "@/components/ui/CloseButton";
import { CodeWell } from "@/components/ui/CodeWell";
import { ComposerField } from "@/components/ui/ComposerField";
import { Disclosure } from "@/components/ui/Disclosure";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { Fact, FactList } from "@/components/ui/FactList";
import { InlineError } from "@/components/ui/InlineError";
import { CONTENT_LINE } from "@/components/ui/ListRow";
import { Markdown } from "@/components/ui/Markdown";
import { Skeleton } from "@/components/ui/Skeleton";
import { PeekSurface } from "@/components/workspace/PeekSurface";
import { isAgent } from "@/domain/activity/agent";
import { isRunCopy } from "@/domain/chat/sessionPresentation";
import { compactingControl, type LiveFacts } from "@/domain/run/liveStatus";
import { toolDisplay } from "@/domain/tool-display";
import { ActivityLane } from "@/features/chat/components/ActivityLane";
import { AssistantProse } from "@/features/chat/components/AssistantProse";
import { SentFileChip } from "@/features/chat/components/AttachedFileChip";
import { DelegatedWorkRow } from "@/features/chat/components/DelegatedWorkRow";
import { LiveTraceRowView } from "@/features/chat/components/LiveTraceRow";
import { WorkResults } from "@/features/chat/components/WorkResults";
import { WorkEvidence, WorkflowDelivery } from "@/features/chat/components/WorkflowWork";
import { useConversationReadMarker } from "@/features/chat/hooks/useChatTranscript";
import {
  PEEK_ROLE,
  agentChatTranscript,
  looksLikeJson,
  spawnTask,
  type AgentSessionView
} from "@/features/chat/lib/agentChatTranscript";
import { readAttachments } from "@/features/chat/lib/composerAttachments";
import { withAttachedFiles } from "@/features/chat/lib/composerHelpers";
import { AGENT_FALLBACK_TITLE, resolveAgentChatPeekTitle } from "@/features/chat/lib/header";
import { forkedParentName, ongoingTopLevelCall } from "@/features/chat/lib/messageShared";
import { useCachedRead } from "@/hooks/useCachedRead";
import { useMutationState } from "@/hooks/useMutationState";
import { useRunDetail } from "@/hooks/useRunDetail";
import { useScrollEngine } from "@/hooks/useScrollEngine";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { fileName } from "@/lib/navigation/fileLocation";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useOnMount } from "@/lib/react/useOnMount";
import { ICON } from "@/lib/theme/icons";
import { refreshSessionSync } from "@/session-sync/client";
import { selectReadingMessage, selectSessionDocument } from "@/session-sync/document";
import { useSessionSync } from "@/session-sync/useSessionSync";
import { useStore, type ActivityItem } from "@/stores";
import { activityItemsOf } from "@/stores/activity-item";
import { withAddedFiles, type AttachedFile } from "@/stores/composer-draft";
import { UI_ROLE, type UiMessageImage } from "@/stores/message-types";
import type { AgentChatPeekState, ChildChatDraftState } from "@/stores/peek-types";
import { sessionById } from "@/stores/session-sets";
import { transcriptDisplayMeta } from "@/stores/transcript-display";

type FetchedPrompt = { readonly sessionId: string; readonly prompt: string | null };
type SideDraft = Exclude<ChildChatDraftState, { phase: "closing" }>;
type PeekTarget =
  | { readonly kind: "agent"; readonly peek: AgentChatPeekState }
  | { readonly kind: "side"; readonly draft: SideDraft };

interface Retry {
  readonly clientId: string;
  readonly displayText: string;
  readonly payload: string;
  readonly images: UiMessageImage[];
  readonly approvalMode: ChatApprovalMode | undefined;
}

const emptyMessages: ReadonlyArray<HistoryMessage> = [];
const PEEK_ATTACHMENT_CHIP =
  "inline-flex items-center gap-1 py-0.5 px-2 border border-edge rounded-full text-metadata text-muted hover:text-danger";

function peekAriaLabel(childChat: boolean, title: string): string {
  if (childChat) return `Side chat: ${title}`;
  return title === AGENT_FALLBACK_TITLE ? "Agent chat" : `Agent chat: ${title}`;
}

function loadedSkillNames(items: ReadonlyArray<ActivityItem>): string[] {
  const names = new Set<string>();
  for (const item of items) {
    if (toolDisplay(item.kind).row !== TOOL_DISPLAY_ROW.skill) continue;
    const raw = item.args ? parseCallArgs(item.args)?.name : undefined;
    const name = typeof raw === "string" ? raw : item.target;
    if (name) names.add(name);
  }
  return [...names];
}

export function AgentChatPeek(): React.JSX.Element | null {
  const peek = useStore((s) => s.agentChatPeek);
  const side = useStore((s) => s.childChatDraft);
  useOnMount(() => {
    if (useStore.getState().childChatDraft?.phase === "closing") dismissChildChat();
  });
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
  const childChat = side?.sourceSessionId !== undefined;
  const { engine, attachScroller } = useScrollEngine();
  const { attachContent } = engine;

  const [draft, setDraft] = useState("");
  const [submittedText, setSubmittedText] = useState<string>();
  const [images, setImages] = useState<UiMessageImage[]>([]);
  const [files, setFiles] = useState<AttachedFile[]>([]);
  const sendState = useMutationState();
  const sending = sendState.busy;
  const [retry, setRetry] = useState<Retry | null>(null);
  const preparing = side !== undefined && side.phase !== "open";
  const composerText = preparing ? side.text : (retry?.displayText ?? draft);
  const { error: sendError, fail: setSendError } = sendState;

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
    const sendOptions = {
      clientId,
      ...(approvalMode === undefined ? {} : { approvalMode }),
      images: pendingImages
    };
    void sendState.run(
      async () => {
        try {
          await sendSessionChatMessage(sessionId, text, sendOptions);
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

  const sync = useSessionSync({ sessionId });
  const sessionView = useMemo<AgentSessionView>(() => {
    if (sync?.projection.kind === "authoritative")
      return { kind: "ready", selection: selectSessionDocument(sync.projection.document) };
    return sync?.phase === "failed" ? { kind: "failed" } : { kind: "loading" };
  }, [sync]);
  const currentSessionId = useStore((s) => s.currentSessionId);
  const root = useStore((s) =>
    peek?.anchorMessageId ? s.messages.get(peek.anchorMessageId) : undefined
  );
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsAnchor = useRef<HTMLButtonElement>(null);
  const close = () => {
    if (!disposable) setAgentChatPeek(null);
    else dismissChildChat();
  };

  const storedTitle = useStore((s) =>
    sessionId === null
      ? "Side chat"
      : resolveAgentChatPeekTitle(sessionId, s.sessions, s.backgroundAgents.rows)
  );
  const paneTitle = disposable ? "Side chat" : storedTitle;
  const sideSource = side?.sourceSessionId;
  const selection = sessionView.kind === LOAD_PHASE.ready ? sessionView.selection : undefined;
  const messages = selection?.messages ?? emptyMessages;
  const running = selection?.run.kind === "running";
  const terminalEventKey = useMemo(() => {
    let key: string | undefined;
    for (const event of selection?.events ?? []) {
      if (isRunTerminalEvent(event)) key = `${event.type}:${event.run_id}`;
    }
    return key;
  }, [selection?.events]);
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
      sessionView.kind !== LOAD_PHASE.failed);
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
    const compaction = selection?.events.findLast(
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

  const spawnItem = useMemo(() => {
    if (root?.role !== UI_ROLE.activity || !sessionId) return null;
    return (
      root.activity.items
        .filter(isAgent)
        .find((item) => item.childAgent?.childSessionId === sessionId) ?? null
    );
  }, [root, sessionId]);
  const spawnPrompt = useMemo(() => spawnTask(spawnItem), [spawnItem]);
  const activeRun = selection?.history.runtime.active_run;
  const runId =
    (activeRun?.kind === RUNTIME_RUN.active ? activeRun.run.run_id : undefined) ??
    spawnItem?.childAgent?.childRunId;
  const runDetail = useRunDetail(runId);
  const displayedRun = runDetail?.run_id === runId ? runDetail : undefined;
  const runModelId =
    displayedRun?.model.kind === RUN_MODEL.model ? displayedRun.model.model_id : undefined;
  const runEffort =
    displayedRun?.reasoning.kind === RUN_REASONING.effort
      ? displayedRun.reasoning.effort
      : undefined;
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
    sessionView.kind === LOAD_PHASE.ready &&
    replies.length > 0 &&
    replies[0]?.role !== PEEK_ROLE.user;
  useAsyncWork(
    (signal) => {
      if (!needsFetchedPrompt || sessionId === null || fetchedPrompt?.sessionId === sessionId)
        return;
      return getChatHistoryApi({
        sessionId,
        window: { kind: HISTORY_WINDOW.aroundSeq, seq: 0 },
        limit: 20
      })
        .then((history) => {
          if (signal.aborted) return;
          const first = history.messages.find(
            (message) =>
              message.role === ROLE.interaction &&
              message.kind === INTERACTION_KIND.assignment &&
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
  const fork = peekSession?.fork.kind === SESSION_FORK.fork ? peekSession.fork : undefined;
  const forkParentId =
    peekSession === undefined || peekSession.parent.kind === SESSION_PARENT.none
      ? undefined
      : peekSession.parent.session_id;
  const readOnly = peekSession !== undefined && isRunCopy(peekSession);
  const empty = replies.length === 0 && !liveStands && !preparing;

  const runDetails = (
    <>
      {displayedRun && (runModelId !== undefined || runEffort !== undefined) && (
        <FactList kind="line">
          <Fact label="Model">{runModelId ?? "Unknown"}</Fact>
          <Fact label="Reasoning">{runEffort ?? "Default"}</Fact>
        </FactList>
      )}
      <RunContextDisclosure
        skills={loadedSkills}
        sources={displayedRun?.local_instructions ?? []}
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
          <ChatSourceContext
            placement="peek"
            time={rootTime}
            source={
              fork && forkParentId
                ? { kind: "fork", parentName: forkedParentName(sessions, forkParentId) }
                : { kind: "excerpt", text: rootPreview || `Started an agent, ${paneTitle}` }
            }
            onJump={() => {
              if (!currentSessionId || !peek?.anchorMessageId) return;
              void navigateToMessage(
                currentSessionId,
                root.sourceMessageId ?? peek.anchorMessageId
              );
            }}
          />
        )}
        <EdgeScroll look="peek" ref={attachScroller}>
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
                sessionView.kind === LOAD_PHASE.ready && <DelegatedWorkRow sessionId={sessionId} />
              )
            }
          >
            {firstSendPending && replies.length === 0 && submitted && (
              <PeekUserRow content={submitted} kind="steer" />
            )}
            {pinnedPrompt && replies[0]?.role !== PEEK_ROLE.user && (
              <PeekUserRow content={pinnedPrompt} kind="brief" />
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
              if (reply.role === UI_ROLE.assistant) {
                return (
                  <div
                    key={reply.id}
                    data-scroll-key={reply.id}
                    className="board-assistant min-w-0 text-label leading-body [overflow-wrap:anywhere] [&_pre]:overflow-x-auto"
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
                    {reply.trace && <WorkEvidence items={reply.trace} sessionId={sessionId} />}
                  </div>
                );
              }
              return (
                <PeekUserRow
                  key={reply.id}
                  scrollKey={reply.id}
                  content={reply.content}
                  kind={!childChat && reply === replies[0] ? "brief" : "steer"}
                />
              );
            })}
            {empty && sessionView.kind === LOAD_PHASE.loading && <Skeleton height="4rem" />}
            {empty && sessionView.kind === LOAD_PHASE.failed && (
              <InlineError>Couldn’t load replies.</InlineError>
            )}
            {empty && sessionView.kind === LOAD_PHASE.ready && (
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
                  <CloseButton
                    variant="bare"
                    key={index}
                    className={PEEK_ATTACHMENT_CHIP}
                    title="Remove image"
                    disabled={retry !== null}
                    onClick={() => setImages((current) => current.filter((_, i) => i !== index))}
                  >
                    Image {index + 1}{" "}
                  </CloseButton>
                ))}
                {files.map((file) => (
                  <CloseButton
                    variant="bare"
                    key={file.path}
                    className={PEEK_ATTACHMENT_CHIP}
                    title={file.path}
                    aria-label={`Remove attached file ${file.name}`}
                    disabled={retry !== null}
                    onClick={() =>
                      setFiles((current) => current.filter((held) => held.path !== file.path))
                    }
                  >
                    <span className="max-w-[24ch] truncate">{file.name}</span>
                  </CloseButton>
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

function SideChatHeading({ sourceSessionId }: { sourceSessionId: string }) {
  const sessions = useStore((state) => state.sessions);
  const name = forkedParentName(sessions, sourceSessionId);
  const preview = usePreview({ kind: "session", ref: sourceSessionId }, { label: name });
  return (
    <span className="flex items-baseline gap-1 min-w-0">
      <span className="shrink-0">Side chat from</span>
      <Button
        variant="bare"
        className="text-accent truncate hover:underline min-w-0"
        onClick={() => void navigateToSession(sourceSessionId)}
        {...preview.triggerProps}
      >
        {name}
      </Button>
      {preview.card}
    </span>
  );
}

function RunContextDisclosure({
  skills,
  sources
}: {
  skills: ReadonlyArray<string>;
  sources: ReadonlyArray<RunLocalInstructionSource>;
}) {
  if (skills.length === 0 && sources.length === 0) return null;
  const [firstSource] = sources;
  const summary = [
    skills.length > 0 ? `Skills: ${skills.join(", ")}` : null,
    sources.length === 1 && firstSource !== undefined
      ? `Instructions: ${fileName(firstSource.path)}`
      : null,
    sources.length > 1 ? `Instructions: ${sources.length} files` : null
  ]
    .filter((part) => part !== null)
    .join(", ");
  return (
    <Disclosure label={summary} note>
      <ul className="pl-4 list-disc">
        {skills.map((name) => (
          <li key={`skill:${name}`}>/{name}</li>
        ))}
        {sources.map((source) => (
          <li key={source.path}>
            <span className="break-all">{source.path}</span>
            {source.status !== "loaded" && <span>, {source.status}</span>}
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

function PeekUserRow({
  content,
  kind,
  scrollKey
}: {
  readonly content: string;
  readonly kind: "steer" | "brief";
  readonly scrollKey?: string;
}) {
  const sent = useMemo(() => splitAttachedFiles(content), [content]);
  return (
    <div
      data-scroll-key={scrollKey}
      className="board-user min-w-0 text-label leading-body"
      data-role="user"
    >
      <MessageContent kind={kind === "brief" ? "brief" : "end"}>
        {sent.files.length > 0 && (
          <div className="board-user__files">
            {sent.files.map((file) => (
              <SentFileChip
                key={file.path}
                name={file.name}
                path={file.path}
                directory={file.directory}
              />
            ))}
          </div>
        )}
        {sent.text.trim().length > 0 && (
          <Bubble kind={kind === "brief" ? "peek-brief" : "peek-steer"}>
            <ClampedText lines={15}>
              <Markdown content={sent.text} className="typeset-verbatim break-words" />
            </ClampedText>
          </Bubble>
        )}
      </MessageContent>
    </div>
  );
}

function SavedAgentWork({ sessionId, turnId }: { sessionId: string; turnId: string }) {
  const [before, setBefore] = useState<string>();
  const read = useCachedRead(JSON.stringify([sessionId, turnId, before]), async () => {
    const loaded = await loadTurnWorkPage({ sessionId, turnId, ...(before ? { before } : {}) });
    return {
      steps: loaded.items.flatMap(activityItemsOf),
      earlier: loaded.page.has_more_before ? (pageBefore(loaded.page) ?? undefined) : undefined
    };
  });
  const page = read.value;
  return (
    <>
      <WorkResults items={[]}>
        {[
          read.loading && <Skeleton key="loading" height="1.75rem" />,
          read.error && (
            <Button key="failure" variant="ghost" onClick={() => void read.refresh()}>
              Couldn’t load results. Retry
            </Button>
          ),
          page?.earlier && (
            <Button key="earlier" variant="ghost" onClick={() => setBefore(page.earlier)}>
              Earlier results
            </Button>
          ),
          before && (
            <Button key="latest" variant="ghost" onClick={() => setBefore(undefined)}>
              Latest results
            </Button>
          )
        ]}
      </WorkResults>
      <WorkEvidence items={page?.steps ?? []} sessionId={sessionId} />
    </>
  );
}
