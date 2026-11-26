import {
  CHAT_BOTTOM_READER,
  CHAT_BOTTOM_READER_ATTRIBUTE as READER
} from "@/components/ui/chatBottomReader";

export { CHAT_BOTTOM_READER };

const PROPERTY = "--chat-bottom-h";

const written = new WeakMap<HTMLElement, string>();

const hostOf = (node: HTMLElement): HTMLElement | null => node.closest<HTMLElement>(".board-chat");

export function writeChatBottom(host: HTMLElement, height: string): void {
  if (written.get(host) === height) return;
  written.set(host, height);
  for (const node of host.querySelectorAll<HTMLElement>(`[${READER}]`))
    node.style.setProperty(PROPERTY, height);
}

export function clearChatBottom(host: HTMLElement): void {
  written.delete(host);
  for (const node of host.querySelectorAll<HTMLElement>(`[${READER}]`))
    node.style.removeProperty(PROPERTY);
}

export function readChatBottom(node: HTMLElement | null): void {
  if (!node) return;
  const host = hostOf(node);
  const height = host ? written.get(host) : undefined;
  if (height !== undefined) node.style.setProperty(PROPERTY, height);
}
