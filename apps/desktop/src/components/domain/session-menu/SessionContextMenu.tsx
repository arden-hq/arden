import type { MenuAction, MenuEntry } from "@/lib/menu/model";
import type { Space } from "@/api/types";
import type { SessionExportFormat } from "@arden-hq/protocol/sessions";
import type { ContextMenuPosition } from "@/components/ui/ContextMenu";
import { copyLinkEntry } from "@/lib/menu/menuEntries";

export interface ContextMenuState extends ContextMenuPosition {
  sessionId: string;
}

export interface SessionMenuTarget {
  readonly spaceId: string | null;
  readonly publicRef: string | null;
  readonly pinned: boolean;
}

export interface SessionMenuHandlers {
  readonly open: () => void;
  readonly newChatInSpace: (spaceId: string) => void;
  readonly rename: () => void;
  readonly togglePin: () => void;
  readonly move: (spaceId: string | null) => void;
  readonly export: (format: SessionExportFormat) => void;
  readonly archive: () => void;
}

export function sessionMenuEntries({
  target,
  spaces,
  handlers,
  mutable = true
}: {
  target: SessionMenuTarget;
  spaces: readonly Space[];
  handlers: SessionMenuHandlers;
  mutable?: boolean;
}): MenuEntry[] {
  const { spaceId, publicRef } = target;
  const write = (run: () => void) => () => {
    if (mutable) run();
  };
  const targets: MenuAction[] = [
    ...(spaceId !== null
      ? [
          {
            id: "move:inbox",
            label: "Chats (no Space)",
            disabled: !mutable,
            run: write(() => handlers.move(null))
          }
        ]
      : []),
    ...spaces
      .filter((space) => space.space_id !== spaceId)
      .map((space) => ({
        id: `move:${space.space_id}`,
        label: space.name,
        disabled: !mutable,
        run: write(() => handlers.move(space.space_id))
      }))
  ];

  return [
    { id: "open", label: "Open chat", run: handlers.open },
    ...(spaceId !== null
      ? [
          {
            id: "new-chat",
            label: "New chat in this Space",
            disabled: !mutable,
            run: write(() => handlers.newChatInSpace(spaceId))
          }
        ]
      : []),
    { id: "divider:copy", type: "separator" },
    ...(publicRef !== null ? [copyLinkEntry({ kind: "session", session_ref: publicRef })] : []),
    {
      id: "export",
      label: "Export as",
      children: [
        { id: "export:archive", label: "Arden archive", run: () => handlers.export("archive") },
        { id: "export:markdown", label: "Markdown", run: () => handlers.export("markdown") },
        { id: "export:json", label: "JSON", run: () => handlers.export("json") },
        { id: "export:jsonl", label: "JSONL", run: () => handlers.export("jsonl") }
      ]
    },
    { id: "divider:change", type: "separator" },
    { id: "rename", label: "Rename", disabled: !mutable, run: write(handlers.rename) },
    {
      id: "pin",
      label: target.pinned ? "Unpin" : "Pin",
      disabled: !mutable,
      run: write(handlers.togglePin)
    },
    ...(targets.length > 0 ? [{ id: "move", label: "Move to", children: targets }] : []),
    { id: "divider:danger", type: "separator" },
    {
      id: "archive",
      label: "Archive",
      disabled: !mutable,
      tone: "danger",
      run: write(handlers.archive)
    }
  ];
}
