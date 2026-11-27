import { UI_ROLE } from "@/stores/message-types";
import { ListState } from "@/components/layout/ListState";
import { CodeWell } from "@/components/ui/CodeWell";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { InlineError } from "@/components/ui/InlineError";
import { Skeleton } from "@/components/ui/Skeleton";
import { AgentWork, SavedAgentWork } from "@/features/chat/components/AgentWork";
import { AssistantProse } from "@/features/chat/components/AssistantProse";
import { PeekUserContent } from "@/features/chat/components/PeekUserContent";
import { WorkflowDelivery } from "@/features/chat/components/WorkflowWork";
import {
  PEEK_ROLE,
  looksLikeJson,
  type AgentChatReply,
  type AgentSessionView
} from "@/features/chat/lib/agentChatTranscript";
import { LOAD_PHASE } from "@/lib/data/loadView";

export function AgentChatPeekTranscript({
  sessionId,
  childChat,
  replies,
  shownReplies,
  submitted,
  pinnedPrompt,
  firstSendPending,
  liveStands,
  preparing,
  sessionViewKind
}: {
  sessionId: string | null;
  childChat: boolean;
  replies: readonly AgentChatReply[];
  shownReplies: readonly AgentChatReply[];
  submitted: string | undefined;
  pinnedPrompt: string | null;
  firstSendPending: boolean;
  liveStands: boolean;
  preparing: boolean;
  sessionViewKind: AgentSessionView["kind"];
}): React.JSX.Element {
  const empty = replies.length === 0 && !liveStands && !preparing;
  return (
    <>
      {firstSendPending && replies.length === 0 && submitted && (
        <div className="board-user min-w-0 text-label leading-body" data-role="user">
          <PeekUserContent content={submitted} />
        </div>
      )}
      {pinnedPrompt && replies[0]?.role !== PEEK_ROLE.user && (
        <div className="board-user min-w-0 text-label leading-body" data-role="user">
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
            {reply.trace && <AgentWork steps={reply.trace} sessionId={sessionId} />}
          </div>
        ) : (
          <div
            key={reply.id}
            data-scroll-key={reply.id}
            className="board-user min-w-0 text-label leading-body"
            data-role="user"
          >
            <PeekUserContent
              content={reply.content}
              kind={!childChat && reply === replies[0] ? "brief" : "steer"}
            />
          </div>
        );
      })}
      {empty && sessionViewKind === LOAD_PHASE.loading && <Skeleton height="4rem" />}
      {empty && sessionViewKind === LOAD_PHASE.failed && (
        <InlineError>Couldn’t load replies.</InlineError>
      )}
      {empty && sessionViewKind === LOAD_PHASE.ready && (
        <ListState>
          <EmptyLine>No replies yet.</EmptyLine>
        </ListState>
      )}
    </>
  );
}
