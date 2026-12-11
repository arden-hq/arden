import { nameText, type SessionName } from "@arden-hq/protocol/sessions";
import { isPublicActivityTool } from "@arden-hq/protocol/views";
import { formatClock } from "@arden-hq/std/time";
import type { SessionListItem } from "@/api/types";
import { CHAT_BOTTOM_READER_ATTRIBUTE as READER } from "@/components/ui/chatBottomReader";
import { activityItemStatus } from "@/domain/activity/agent";
import { messageInSourceFocus } from "@/domain/chat/messageSourceFocus";
import { useStore, type ActivityItem, type Role, type UiMessage } from "@/stores";
import { activityOf } from "@/stores/activity-item";
import { ACTIVITY_ITEM_STATUS } from "@/stores/activity-types";
import { hasRole, UI_ROLE, type UiMessageOf } from "@/stores/message-types";
import { QUEUED_STATUS, type QueuedMessage } from "@/stores/queue-types";
import { sessionById } from "@/stores/session-sets";

export function isWaitingQueuedMessage(message: QueuedMessage): boolean {
  return message.status !== QUEUED_STATUS.sending;
}

const BOTTOM_PROPERTY = "--chat-bottom-h";
const bottomWritten = new WeakMap<HTMLElement, string>();
const bottomHostOf = (node: HTMLElement): HTMLElement | null =>
  node.closest<HTMLElement>(".board-chat");

export function writeChatBottom(host: HTMLElement, height: string): boolean {
  if (bottomWritten.get(host) === height) return false;
  bottomWritten.set(host, height);
  for (const node of host.querySelectorAll<HTMLElement>(`[${READER}]`))
    node.style.setProperty(BOTTOM_PROPERTY, height);
  return true;
}

export function clearChatBottom(host: HTMLElement): void {
  bottomWritten.delete(host);
  for (const node of host.querySelectorAll<HTMLElement>(`[${READER}]`))
    node.style.removeProperty(BOTTOM_PROPERTY);
}

export function readChatBottom(node: HTMLElement | null): void {
  if (!node) return;
  const host = bottomHostOf(node);
  const height = host ? bottomWritten.get(host) : undefined;
  if (height !== undefined) node.style.setProperty(BOTTOM_PROPERTY, height);
}

const DOCK_PROPERTY = "--chat-dock-h";
const dockHost = new WeakMap<HTMLElement, HTMLElement>();

export function writeChatDock(node: HTMLElement, height: number): void {
  const host = bottomHostOf(node) ?? dockHost.get(node) ?? null;
  if (!host) return;
  if (height > 0) dockHost.set(node, host);
  else dockHost.delete(node);
  const value = height > 0 ? `calc(${height}px + var(--space-2))` : "0px";
  if (host.style.getPropertyValue(DOCK_PROPERTY) !== value)
    host.style.setProperty(DOCK_PROPERTY, value);
}

export function clearChatDock(host: HTMLElement): void {
  host.style.removeProperty(DOCK_PROPERTY);
}

export const trimmedNameOf = (
  session: { readonly name: SessionName } | undefined
): string | undefined => (session === undefined ? undefined : nameText(session.name)?.trim());

export function forkClockTime(at: string): string {
  return formatClock(new Date(at));
}

export function forkedParentName(
  sessions: ReadonlyArray<SessionListItem>,
  parentId: string
): string {
  return trimmedNameOf(sessionById(sessions, parentId)) || "parent Chat";
}

export type MessageRole = typeof UI_ROLE.user | typeof UI_ROLE.assistant;

export interface HostedRow {
  readonly slot: HTMLElement;
  readonly id: string;
  readonly role: MessageRole;
}

export const slotIn = (target: EventTarget | null): HostedRow | undefined => {
  if (!(target instanceof Element)) return undefined;
  const message = target.closest<HTMLElement>(".board-assistant, .board-user");
  const id = message?.dataset.id;
  if (message === null || id === undefined) return undefined;
  const slot = message.querySelector<HTMLElement>(`[data-message-actions-for="${CSS.escape(id)}"]`);
  const role = slot?.dataset.messageActionsRole;
  if (!slot || (role !== UI_ROLE.user && role !== UI_ROLE.assistant)) return undefined;
  return { slot, id, role };
};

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
        isPublicActivityTool(item.kind, item.presentation ?? undefined) &&
        activityItemStatus(item) === ACTIVITY_ITEM_STATUS.ongoing
    ) ?? null
  );
}

export const SOURCE_FOCUS_SCROLL_CLASS = "scroll-mt-20";
export const SOURCE_FOCUS_CLASS = `${SOURCE_FOCUS_SCROLL_CLASS} rounded-card bg-[var(--source-focus-tint)]`;

export function useMessage(id: string): UiMessage | undefined {
  return useStore((s) => s.messages.get(id));
}

export function useRoleMessage<R extends Role>(id: string, role: R): UiMessageOf<R> | undefined {
  return useStore((s) => {
    const message = s.messages.get(id);
    return message !== undefined && hasRole(message, role) ? message : undefined;
  });
}

export function useSourceFocused(id: string): boolean {
  return useStore((s) =>
    messageInSourceFocus(s.messages.get(id), s.sourceFocus, s.currentSessionId)
  );
}

export function entryAnimation(message: UiMessage, className: string): string | undefined {
  return message.suppressEntryMotion ? undefined : className;
}
