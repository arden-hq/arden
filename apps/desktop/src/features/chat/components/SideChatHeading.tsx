import { Button } from "@/components/ui/Button";
import { prefetchSession } from "@/actions/prefetch";
import { useStore } from "@/stores";
import { navigateToSession } from "@/actions/navigation";
import { forkedParentName } from "@/features/chat/lib/fork";
import { usePreview } from "@/components/domain/preview/usePreview";

export function SideChatHeading({
  sourceSessionId
}: {
  sourceSessionId: string;
}): React.JSX.Element {
  const sessions = useStore((state) => state.sessions);
  const name = forkedParentName(sessions, sourceSessionId);
  const preview = usePreview(
    { kind: "session", ref: sourceSessionId },
    { label: name, warm: () => void prefetchSession(sourceSessionId) }
  );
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
