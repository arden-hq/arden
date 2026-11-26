import { memo } from "react";
import clsx from "clsx";
import { chatGroupAttributes } from "@/domain/chat/chatGroups";
import { CHAT_ROLE, chatRole } from "@/domain/chat/chatRole";
import { useStore } from "@/stores";
import { UI_ROLE } from "@/stores/message-types";
import { turnsContinuingWork } from "@/stores/transcript-display";
import { messageChatGroupMark } from "@/stores/transcript-display";
import { WikiLinks } from "@/components/domain/WikiLinks";
import { MessageFrame } from "@/features/chat/components/MessageActions";
import { Bubble } from "@/components/layout/MessageContent";
import {
  SOURCE_FOCUS_SCROLL_CLASS,
  entryAnimation,
  useRoleMessage,
  useSourceFocused
} from "@/features/chat/lib/messageShared";
import { AssistantProse } from "@/features/chat/components/AssistantProse";

export const AssistantMessage = memo(function AssistantMessage({
  id,
  isFinal = true
}: {
  id: string;
  isFinal?: boolean;
}) {
  const message = useRoleMessage(id, UI_ROLE.assistant);
  const sourceFocused = useSourceFocused(id);
  const streamingTurn = useStore((s) => (s.running ? s.currentTurnId : null));
  const currentSessionId = useStore((s) => s.currentSessionId);
  const continues = useStore((s) =>
    message?.turnId ? turnsContinuingWork(s.order, s.transcriptDisplay).has(message.turnId) : false
  );
  const isStreaming = Boolean(
    message &&
    streamingTurn !== null &&
    message.turnId === streamingTurn &&
    message.turn?.endedAt === null
  );
  if (!message) return null;
  if (!isFinal && !isStreaming && !message.content.trim()) return null;
  return (
    <article
      className={clsx(
        "board-assistant board-assistant--bubble group grid grid-cols-[minmax(0,1fr)] min-w-0",
        message.replacesAnswer
          ? "animate-answer-replace"
          : entryAnimation(message, "animate-fade-in"),
        isStreaming && "is-streaming",
        sourceFocused && SOURCE_FOCUS_SCROLL_CLASS
      )}
      data-id={id}
      data-reveal-scope
      {...chatRole(CHAT_ROLE.agent)}
      {...chatGroupAttributes(messageChatGroupMark(message, continues))}
      data-phase={message.assistantPhase}
      data-source-focus={sourceFocused ? "true" : undefined}
      data-source-index={message.sourceIndex}
    >
      <MessageFrame id={id} role="assistant" actions={!isStreaming}>
        <Bubble kind="assistant">
          <WikiLinks>
            <AssistantProse
              content={message.content}
              messageId={id}
              sessionId={currentSessionId}
              streaming={isStreaming}
              beingFixed={message.beingFixed}
            />
          </WikiLinks>
        </Bubble>
      </MessageFrame>
    </article>
  );
});
