import { SESSION_FORK, SESSION_PARENT } from "@arden-hq/protocol/sessions";
import { ChatSourceContext } from "@/components/layout/ChatSourceContext";
import { useStore } from "@/stores";
import { selectSettledSession } from "@/stores/session-sets";
import { navigateToSession } from "@/actions/navigation";
import { forkClockTime, forkedParentName } from "@/features/chat/lib/fork";

export function ForkedFromRow(): React.JSX.Element | null {
  const session = useStore((s) => selectSettledSession(s));
  const sessions = useStore((s) => s.sessions);
  const fork = session?.fork;
  const parent = session?.parent;
  if (!fork || fork.kind !== SESSION_FORK.fork || !parent || parent.kind === SESSION_PARENT.none)
    return null;
  const parentId = parent.session_id;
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
