import { Button } from "@/components/ui/Button";
import { useStore } from "@/stores";
import { selectSettledSession } from "@/stores/session-sets";
import { navigateToSession } from "@/actions/navigation";
import { forkClockTime, forkedParentName } from "@/features/chat/lib/fork";
import { Badge } from "@/components/ui/Badge";

export function ForkedFromRow(): React.JSX.Element | null {
  const session = useStore((s) => selectSettledSession(s));
  const sessions = useStore((s) => s.sessions);
  const fork = session?.fork;
  const parentId = session?.parent_session_id;
  if (!fork || !parentId) return null;
  return (
    <div className="board-chat__forked" role="note">
      <Badge tone="accent">Forked</Badge>
      <span className="board-chat__forked-text">
        Continues <em>{forkedParentName(sessions, parentId)}</em> from {forkClockTime(fork.at)}
      </span>
      <Button
        variant="bare"
        className="board-chat__forked-jump"
        onClick={() =>
          void navigateToSession(parentId, { around: fork.turn_id, focusMessageId: fork.turn_id })
        }
      >
        Open there
      </Button>
    </div>
  );
}
