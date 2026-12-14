import { memo } from "react";
import clsx from "clsx";
import { stripBubbleBreaks, stripCitationMarkers } from "@arden-hq/protocol/chat";
import { chatGroupAttributes } from "@/domain/chat/chatGroups";
import { chatRole } from "@/domain/chat/chatRole";
import { useStore } from "@/stores";
import { UI_ROLE } from "@/stores/message-types";
import { turnsContinuingWork } from "@/stores/transcript-display";
import { messageChatGroupMark } from "@/stores/transcript-display";
import { WikiLinks } from "@/components/domain/WikiLinks";
import { MessageFrame } from "@/features/chat/components/MessageActions";
import {
  SOURCE_FOCUS_SCROLL_CLASS,
  entryAnimation,
  useRoleMessage,
  useSourceFocused
} from "@/features/chat/lib/messageShared";
import { answerBlockOwner } from "@/features/chat/answer-ui/blockHost";
import { AssistantProse } from "@/features/chat/components/AssistantProse";

export const AssistantMessage = memo(function AssistantMessage({ id }: { id: string }) {
  const message = useRoleMessage(id, UI_ROLE.assistant);
  const sourceFocused = useSourceFocused(id);
  const streamingTurn = useStore((s) => (s.running ? s.currentTurnId : null));
  const currentSessionId = useStore((s) => s.currentSessionId);
  const blockIndexOffset = useStore(
    (s) => answerBlockOwner(s.messages, s.order, id).blockIndexOffset
  );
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
  if (!stripBubbleBreaks(stripCitationMarkers(message.content)).trim()) return null;
  const answerMessageId = message.reactionMessageId ?? id;
  return (
    <article
      className={clsx(
        "board-assistant board-assistant--bubble group grid grid-cols-[minmax(0,1fr)] min-w-0",
        message.replacesAnswer ? "animate-answer-replace" : entryAnimation(message, "board-arrive"),
        isStreaming && "is-streaming",
        sourceFocused && SOURCE_FOCUS_SCROLL_CLASS
      )}
      data-id={id}
      data-reveal-scope
      {...chatRole("agent")}
      {...chatGroupAttributes(messageChatGroupMark(message, continues))}
      data-phase={message.assistantPhase}
      data-source-focus={sourceFocused ? "true" : undefined}
      data-source-index={message.sourceIndex}
    >
      <MessageFrame id={id} role="assistant" actions={!isStreaming}>
        <WikiLinks>
          <AssistantProse
            content={message.content}
            messageId={answerMessageId}
            blockIndexOffset={blockIndexOffset}
            sessionId={currentSessionId}
            streaming={isStreaming}
            beingFixed={message.beingFixed}
            splitBubbles
            singleBubble={message.singleBubble === true}
            entryMotion={!message.suppressEntryMotion}
          />
        </WikiLinks>
      </MessageFrame>
    </article>
  );
});
