import { useStore } from "@/stores";
import { UserMessage } from "@/features/chat/components/UserMessage";
import { AssistantMessage } from "@/features/chat/components/AssistantMessage";
import { ReasoningMessage } from "@/features/chat/components/ReasoningMessage";
import { StatusMessage, ErrorMessage } from "@/features/chat/components/SimpleMessages";
import { ActivityMessage } from "@/features/chat/components/ActivityMessage";
import { SenderRow } from "@/features/chat/components/SenderRow";
import { ConnectionRow } from "@/features/chat/components/ConnectionRow";
import { AnsweredAsk } from "@/features/chat/components/ChatQuestions";
import { hasSenderRow } from "@/domain/chat/senders";
import { isInternalWorkMessage } from "@arden-hq/protocol/views";
import { handoffSource } from "@/domain/chat/handoff";
import { HandoffMessage } from "@/features/chat/components/HandoffMessage";

export function Message({ id, isFinal = true }: { id: string; isFinal?: boolean }) {
  const role = useStore((s) => s.messages.get(id)?.role);
  const sender = useStore((s) => hasSenderRow(s.messages.get(id)));
  const internal = useStore((s) => {
    const message = s.messages.get(id);
    return message !== undefined && isInternalWorkMessage(message);
  });
  const answered = useStore((s) => {
    const message = s.messages.get(id);
    return message?.role === "user" && message.questionAnswerId !== undefined;
  });
  const handoff = useStore((s) => handoffSource(s.messages.get(id)) !== null);
  const connection = useStore((s) => {
    const message = s.messages.get(id);
    return message?.role === "user" && message.connection !== undefined;
  });
  if (internal) return null;
  if (connection) return <ConnectionRow id={id} />;
  if (handoff) return <HandoffMessage id={id} />;
  if (answered) return <AnsweredAsk id={id} />;
  if (sender) return <SenderRow id={id} />;
  if (!role) return null;
  switch (role) {
    case "user":
      return <UserMessage id={id} />;
    case "automation":
      return <SenderRow id={id} />;
    case "assistant":
      return <AssistantMessage id={id} isFinal={isFinal} />;
    case "reasoning":
      return <ReasoningMessage id={id} />;
    case "activity":
      return <ActivityMessage id={id} />;
    case "todo":
      return null;
    case "error":
      return <ErrorMessage id={id} />;
    case "status":
      return <StatusMessage id={id} />;
  }
}
