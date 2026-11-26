import type { ActivityItem } from "@/stores";
import { ACTIVITY_ITEM_PRESENTATION } from "@/stores/activity-types";

export function isConversationItem(item: ActivityItem): boolean {
  return (
    item.presentation === ACTIVITY_ITEM_PRESENTATION.conversation ||
    item.presentation === ACTIVITY_ITEM_PRESENTATION.status
  );
}
