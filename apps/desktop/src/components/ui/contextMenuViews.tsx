import { ContextMenuRows } from "@/components/ui/ContextMenuRows";
import type { NestedView } from "@/components/ui/NestedViews";
import type { MenuEntry } from "@/lib/menu/model";

export function contextMenuViews(
  entries: readonly MenuEntry[],
  { onClose }: { onClose: () => void }
): NestedView[] {
  return entries.flatMap((entry) =>
    "children" in entry
      ? [
          {
            id: entry.id,
            title: entry.label,
            kind: "menu" as const,
            render: (open: (id: string) => void) => (
              <ContextMenuRows entries={entry.children} onClose={onClose} openView={open} />
            )
          }
        ]
      : []
  );
}
