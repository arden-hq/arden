import { INBOX_FAILURE_ORIGIN } from "@/lib/protocolValues/states";
import type { InboxItem, InboxView } from "@arden-hq/protocol/inbox";
import { INBOX_ITEM_SOURCE } from "@/lib/protocolValues/inbox";

export function waitingItems(view: InboxView): InboxItem[] {
  return view.groups
    .flatMap((group) => group.items)
    .filter((item) => item.counted && !toldByRecord(item));
}

function toldByRecord(item: InboxItem): boolean {
  return (
    item.source === INBOX_ITEM_SOURCE.failure &&
    item.origin.kind !== INBOX_FAILURE_ORIGIN.workflow &&
    item.run_count > 0
  );
}

export function itemKeys(view: InboxView): string[] {
  return view.groups.flatMap((group) => group.items.map((item) => item.key));
}
