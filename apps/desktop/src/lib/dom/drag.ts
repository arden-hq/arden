import { decodeJsonText } from "@/lib/data/jsonText";
import type { EntityReference } from "@/lib/navigation/entityReferences";

const REF_DRAG_TYPE = "application/x-arden-ref";

export const DRAG_PAYLOAD_KIND = { chat: "chat", ref: "ref" } as const;

export type DragPayload =
  | { readonly kind: typeof DRAG_PAYLOAD_KIND.chat; readonly session_id: string }
  | ({ readonly kind: typeof DRAG_PAYLOAD_KIND.ref } & Pick<EntityReference, "label" | "href">);

export function setDragPayload(
  dataTransfer: DataTransfer,
  items: DragPayload[],
  text: string
): void {
  if (items.length === 0) return;
  dataTransfer.setData(REF_DRAG_TYPE, JSON.stringify(items));
  dataTransfer.setData("text/plain", text);
  dataTransfer.effectAllowed = "copyMove";
}

export function readDragPayload(dataTransfer: DataTransfer): DragPayload[] {
  const raw = dataTransfer.getData(REF_DRAG_TYPE);
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = decodeJsonText(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (item): item is DragPayload =>
      typeof item === "object" &&
      item !== null &&
      ((item as DragPayload).kind === DRAG_PAYLOAD_KIND.chat
        ? typeof (item as { session_id?: unknown }).session_id === "string"
        : (item as DragPayload).kind === DRAG_PAYLOAD_KIND.ref &&
          typeof (item as { label?: unknown }).label === "string" &&
          typeof (item as { href?: unknown }).href === "string")
  );
}

export const carriesDragPayload = (dataTransfer: DataTransfer): boolean =>
  Array.from(dataTransfer.types).includes(REF_DRAG_TYPE);
