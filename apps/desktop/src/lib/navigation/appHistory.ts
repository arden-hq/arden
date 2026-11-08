import type { AppDestination } from "@/api/navigation";
import { NavigationHistory } from "@/lib/navigation/navigationHistory";

function sameDestination(left: AppDestination, right: AppDestination): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "home" && right.kind === "home")
    return left.newChatSpaceId === right.newChatSpaceId;
  if (left.kind === "session" && right.kind === "session")
    return left.session_id === right.session_id;
  if (left.kind === "space" && right.kind === "space") return left.space_id === right.space_id;
  if (left.kind === "automation" && right.kind === "automation")
    return left.task_id === right.task_id;
  if (left.kind === "task" && right.kind === "task") return left.item_id === right.item_id;
  if (left.kind === "memory" && right.kind === "memory")
    return (left.path ?? null) === (right.path ?? null);
  return true;
}

export const appHistory = new NavigationHistory<AppDestination>(sameDestination);

export { sameDestination };

export function visitedSessionIds(): string[] {
  const ids = new Set<string>();
  for (const location of appHistory.locations()) {
    if (location.kind === "session") ids.add(location.session_id);
  }
  return [...ids];
}
