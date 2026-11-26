import { UI_ROLE } from "@/stores/message-types";
import { useStore } from "@/stores";
import { UserMessage } from "@/features/chat/components/UserMessage";
import { AssistantMessage } from "@/features/chat/components/AssistantMessage";
import { StatusMessage, ErrorMessage } from "@/features/chat/components/SimpleMessages";
import { ActivityMessage } from "@/features/chat/components/ActivityMessage";
import { SenderRow } from "@/features/chat/components/SenderRow";
import { ConnectionRow } from "@/features/chat/components/ConnectionRow";
import { AnsweredAsk } from "@/features/chat/components/ChatQuestions";
import { hasSenderRow, isInternalWork } from "@/domain/chat/senders";
import { handoffSource } from "@/domain/chat/handoff";
import { HandoffMessage } from "@/features/chat/components/HandoffMessage";
import { steeredAnswerId } from "@/stores/transcript-display";

export function Message({
  id,
  isFinal = true
}: {
  id: string;
  isFinal?: boolean;
}): React.JSX.Element | null {
  const role = useStore((s) => s.messages.get(id)?.role);
  const sender = useStore((s) => hasSenderRow(s.messages.get(id)));
  const internal = useStore((s) => {
    const message = s.messages.get(id);
    return isInternalWork(message);
  });
  const answered = useStore((s) => {
    const message = s.messages.get(id);
    return message?.role === UI_ROLE.user && steeredAnswerId(message) !== null;
  });
  const handoff = useStore((s) => handoffSource(s.messages.get(id)) !== null);
  const connection = useStore((s) => {
    const message = s.messages.get(id);
    return message?.role === UI_ROLE.user && message.connection !== null;
  });
  if (internal) return null;
  if (connection) return <ConnectionRow id={id} />;
  if (handoff) return <HandoffMessage id={id} />;
  if (answered) return <AnsweredAsk id={id} />;
  if (sender) return <SenderRow id={id} />;
  if (!role) return null;
  switch (role) {
    case UI_ROLE.user:
      return <UserMessage id={id} />;
    case UI_ROLE.automation:
      return <SenderRow id={id} />;
    case UI_ROLE.assistant:
      return <AssistantMessage id={id} isFinal={isFinal} />;
    case UI_ROLE.reasoning:
      return null;
    case UI_ROLE.activity:
      return <ActivityMessage id={id} />;
    case UI_ROLE.todo:
      return null;
    case UI_ROLE.error:
      return <ErrorMessage id={id} />;
    case UI_ROLE.status:
      return <StatusMessage id={id} />;
  }
}
