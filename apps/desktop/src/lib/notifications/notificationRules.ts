import type { InboxItem, InboxView } from "@arden-hq/protocol/inbox";

export function waitingItems(view: InboxView): InboxItem[] {
  return view.groups
    .flatMap((group) => group.items)
    .filter((item) => item.counted && !toldByRecord(item));
}

function toldByRecord(item: InboxItem): boolean {
  return item.source === "failure" && item.origin.kind !== "workflow" && item.run_count > 0;
}

export function itemKeys(view: InboxView): string[] {
  return view.groups.flatMap((group) => group.items.map((item) => item.key));
}
