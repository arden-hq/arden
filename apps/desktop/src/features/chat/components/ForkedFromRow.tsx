import { ChatSourceContext } from "@/components/layout/ChatSourceContext";
import { useStore } from "@/stores";
import { selectSettledSession } from "@/stores/session-sets";
import { navigateToSession } from "@/actions/navigation";
import { forkClockTime, forkedParentName } from "@/features/chat/lib/fork";

export function ForkedFromRow(): React.JSX.Element | null {
  const session = useStore((s) => selectSettledSession(s));
  const sessions = useStore((s) => s.sessions);
  const fork = session?.fork;
  const parentId = session?.parent_session_id;
  if (!fork || !parentId) return null;
  return (
    <ChatSourceContext
      placement="transcript"
      time={forkClockTime(fork.at)}
      source={{ kind: "fork", parentName: forkedParentName(sessions, parentId) }}
      onJump={() =>
        void navigateToSession(parentId, { around: fork.turn_id, focusMessageId: fork.turn_id })
      }
    />
  );
}
