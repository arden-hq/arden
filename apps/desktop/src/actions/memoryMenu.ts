import type { MenuEntry } from "@/lib/menu/model";
import { shortcutLabel } from "@/lib/shell/shortcuts";
import { copyEntry, copyLinkEntry } from "@/lib/menu/menuEntries";

export interface MemoryPageMenuVerbs {
  readonly open?: (() => void) | undefined;
  readonly edit?: (() => void) | undefined;
  readonly rename?: (() => void) | undefined;
  readonly archive?: (() => void) | undefined;
}

export function memoryPageMenuEntries({
  path,
  writable,
  verbs,
  local = []
}: {
  path: string;
  writable: boolean;
  verbs: MemoryPageMenuVerbs;
  local?: readonly MenuEntry[] | undefined;
}): MenuEntry[] {
  const { open, edit, rename, archive } = verbs;
  const opens: MenuEntry[] = [
    ...(open ? [{ id: "open", label: "Open", run: open }] : []),
    ...(edit
      ? [
          {
            id: "edit",
            label: "Edit",
            shortcut: shortcutLabel("editMemoryPage"),
            disabled: !writable,
            run: edit
          }
        ]
      : [])
  ];
  return [
    ...opens,
    ...(opens.length > 0 ? [{ id: "divider:copy", type: "separator" as const }] : []),
    copyEntry("copy-path", "Copy path", path),
    copyLinkEntry({ kind: "memory", path }),
    ...(rename
      ? [
          { id: "divider:change", type: "separator" as const },
          { id: "rename", label: "Rename", disabled: !writable, run: rename }
        ]
      : []),
    ...(local.length > 0 ? [{ id: "divider:local", type: "separator" as const }, ...local] : []),
    ...(archive
      ? [
          { id: "divider:danger", type: "separator" as const },
          {
            id: "archive",
            label: "Archive",
            tone: "danger" as const,
            disabled: !writable,
            run: archive
          }
        ]
      : [])
  ];
}
