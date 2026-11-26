import { ACTIVITY_ITEM_STATUS } from "@/stores/activity-types";
import { isPublicActivityTool } from "@arden-hq/protocol/views";
import type { ActivityItem, UiMessage } from "@/stores";
import { activityItemStatus } from "@/domain/activity/agent";
import { activityOf } from "@/stores/activity-item";

export function ongoingForegroundCall(
  activityMessage: UiMessage | null | undefined
): ActivityItem | null {
  return ongoingTopLevelCall(activityOf(activityMessage ?? undefined)?.items ?? []);
}

export function ongoingTopLevelCall(items: ReadonlyArray<ActivityItem>): ActivityItem | null {
  return (
    items.findLast(
      (item) =>
        !item.parentToolId &&
        isPublicActivityTool({ name: item.kind, presentation: item.presentation ?? undefined }) &&
        activityItemStatus(item) === ACTIVITY_ITEM_STATUS.ongoing
    ) ?? null
  );
}
