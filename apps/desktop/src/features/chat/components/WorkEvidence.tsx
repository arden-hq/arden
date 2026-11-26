import { type ActivityItem } from "@/stores";
import { isCodeMode } from "@/domain/activity/agent";
import { WorkflowWork } from "@/features/chat/components/WorkflowWork";
import { WorkResults } from "@/features/chat/components/WorkResults";
import { ACTIVITY_ITEM_PRESENTATION } from "@/stores/activity-types";

export function WorkEvidence({
  items,
  sessionId,
  messageId
}: {
  items: readonly ActivityItem[];
  sessionId: string | null;
  messageId?: string | undefined;
}): React.JSX.Element {
  const visibleItems = items.filter(
    (item) => item.presentation !== ACTIVITY_ITEM_PRESENTATION.status
  );
  return (
    <>
      {visibleItems.filter(isCodeMode).map((item) => (
        <WorkflowWork key={item.id} item={item} sessionId={sessionId} messageId={messageId} />
      ))}
      <WorkResults items={visibleItems.filter((item) => !isCodeMode(item))} messageId={messageId} />
    </>
  );
}
