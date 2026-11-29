import type { MenuEntry } from "@/lib/menu/model";
import type { SessionListItem } from "@/api/types";
import type { EntityReference } from "@/lib/navigation/entityReferences";
import {
  insertChatMention,
  insertEntityReference,
  serializeEditor
} from "@/features/chat/lib/mentionEditor";

export function composer(): HTMLElement | null {
  return document.querySelector<HTMLElement>("#message-input");
}

export function addToMessage(
  reference: Pick<EntityReference, "label" | "href"> | { session: SessionListItem }
): MenuEntry[] {
  const input = composer();
  if (!input) return [];
  return [
    {
      id: "add-to-message",
      label: "Add to message",
      run: () => {
        const end = serializeEditor(input).length;
        if ("session" in reference) insertChatMention(input, end, end, reference.session);
        else insertEntityReference(input, end, end, reference);
      }
    }
  ];
}
