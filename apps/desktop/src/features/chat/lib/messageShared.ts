import { useStore, type Role, type UiMessage } from "@/stores";
import { hasRole, type UiMessageOf } from "@/stores/message-types";
import { messageInSourceFocus } from "@/domain/chat/messageSourceFocus";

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
    messageInSourceFocus(id, s.messages.get(id), s.sourceFocus, s.currentSessionId)
  );
}

export function entryAnimation(message: UiMessage, className: string): string | undefined {
  return message.suppressEntryMotion ? undefined : className;
}
