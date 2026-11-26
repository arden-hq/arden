import type { AppDestination } from "@/api/navigation";
import { NavigationHistory } from "@/lib/navigation/navigationHistory";
import {
  APP_DESTINATION_KIND,
  AUTOMATION_DESTINATION,
  MEMORY_DESTINATION
} from "@/lib/protocolValues/misc";

function sameDestination(left: AppDestination, right: AppDestination): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === APP_DESTINATION_KIND.home && right.kind === APP_DESTINATION_KIND.home)
    return left.newChatSpaceId === right.newChatSpaceId;
  if (left.kind === APP_DESTINATION_KIND.session && right.kind === APP_DESTINATION_KIND.session)
    return left.session_id === right.session_id;
  if (left.kind === APP_DESTINATION_KIND.space && right.kind === APP_DESTINATION_KIND.space)
    return left.space_id === right.space_id;
  if (
    left.kind === APP_DESTINATION_KIND.automation &&
    right.kind === APP_DESTINATION_KIND.automation
  )
    return (
      left.target.kind === right.target.kind &&
      (left.target.kind === AUTOMATION_DESTINATION.list ||
        (right.target.kind === AUTOMATION_DESTINATION.automation &&
          left.target.task_id === right.target.task_id))
    );
  if (left.kind === APP_DESTINATION_KIND.task && right.kind === APP_DESTINATION_KIND.task)
    return left.item_id === right.item_id;
  if (left.kind === APP_DESTINATION_KIND.memory && right.kind === APP_DESTINATION_KIND.memory)
    return (
      left.target.kind === right.target.kind &&
      (left.target.kind === MEMORY_DESTINATION.index ||
        (right.target.kind === MEMORY_DESTINATION.page && left.target.path === right.target.path))
    );
  return true;
}

export function replacesHistoryEntry(
  current: AppDestination,
  next: AppDestination,
  spaceOf: (sessionId: string) => string | null | undefined
): boolean {
  if (current.kind === APP_DESTINATION_KIND.home) return current.newChatSpaceId === undefined;
  if (current.kind === APP_DESTINATION_KIND.space && next.kind === APP_DESTINATION_KIND.session)
    return spaceOf(next.session_id) === current.space_id;
  if (current.kind !== next.kind) return false;
  if (current.kind === APP_DESTINATION_KIND.memory && next.kind === APP_DESTINATION_KIND.memory)
    return current.target.kind === MEMORY_DESTINATION.index;
  if (
    current.kind === APP_DESTINATION_KIND.automation &&
    next.kind === APP_DESTINATION_KIND.automation
  )
    return current.target.kind === AUTOMATION_DESTINATION.list;
  return false;
}

export const appHistory = new NavigationHistory<AppDestination>(sameDestination);

export { sameDestination };

export function visitedSessionIds(): string[] {
  const ids = new Set<string>();
  for (const location of appHistory.locations()) {
    if (location.kind === APP_DESTINATION_KIND.session) ids.add(location.session_id);
  }
  return [...ids];
}
