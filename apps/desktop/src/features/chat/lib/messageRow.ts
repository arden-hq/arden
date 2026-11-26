import { UI_ROLE } from "@/stores/message-types";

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
