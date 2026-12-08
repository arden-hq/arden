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
    return (
      left.target.kind === right.target.kind &&
      (left.target.kind === "list" ||
        (right.target.kind === "automation" && left.target.task_id === right.target.task_id))
    );
  if (left.kind === "task" && right.kind === "task") return left.item_id === right.item_id;
  if (left.kind === "memory" && right.kind === "memory")
    return (
      left.target.kind === right.target.kind &&
      (left.target.kind === "index" ||
        (right.target.kind === "page" && left.target.path === right.target.path))
    );
  if (left.kind === "settings" && right.kind === "settings") {
    if (left.tab.kind !== right.tab.kind) return false;
    if (left.tab.kind === "general") return true;
    if (left.tab.kind === "tab" && right.tab.kind === "tab")
      return left.tab.tab_id === right.tab.tab_id;
    return (
      left.tab.kind === "target" &&
      right.tab.kind === "target" &&
      left.tab.tab_id === right.tab.tab_id &&
      left.tab.target_id === right.tab.target_id
    );
  }
  return true;
}

export function replacesHistoryEntry(
  current: AppDestination,
  next: AppDestination,
  spaceOf: (sessionId: string) => string | null | undefined
): boolean {
  if (current.kind === "home") return current.newChatSpaceId === undefined;
  if (current.kind === "space" && next.kind === "session")
    return spaceOf(next.session_id) === current.space_id;
  if (current.kind !== next.kind) return false;
  if (current.kind === "memory" && next.kind === "memory") return current.target.kind === "index";
  if (current.kind === "automation" && next.kind === "automation")
    return current.target.kind === "list";
  return false;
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
