import type { ActivityItem } from "@/stores";

export function isConversationItem(item: ActivityItem): boolean {
  return item.presentation === "conversation" || item.presentation === "status";
}
