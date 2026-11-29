import type { MenuAction, MenuEntry } from "@/lib/menu/model";
import type { Space } from "@/api/types";
import type { SessionExportFormat } from "@arden-hq/protocol/sessions";
import type { ContextMenuPosition } from "@/components/ui/ContextMenu";
import { copyLinkEntry } from "@/lib/menu/menuEntries";
import { SESSION_MENU_ENTRY_ID } from "@/components/domain/session-menu/sessionMenuEntryId";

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
  readonly move: (spaceId: string) => void;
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
  const targets: MenuAction[] = spaces
    .filter((space) => space.space_id !== spaceId)
    .map((space) => ({
      id: `move:${space.space_id}`,
      label: space.name,
      disabled: !mutable,
      run: write(() => handlers.move(space.space_id))
    }));

  return [
    { id: SESSION_MENU_ENTRY_ID.open, label: "Open chat", run: handlers.open },
    ...(spaceId !== null
      ? [
          {
            id: SESSION_MENU_ENTRY_ID.newChat,
            label: "New chat in this Space",
            disabled: !mutable,
            run: write(() => handlers.newChatInSpace(spaceId))
          }
        ]
      : []),
    { id: SESSION_MENU_ENTRY_ID.dividerCopy, type: "separator" },
    ...(publicRef !== null ? [copyLinkEntry({ kind: "session", session_ref: publicRef })] : []),
    {
      id: SESSION_MENU_ENTRY_ID.export,
      label: "Export as",
      children: [
        {
          id: SESSION_MENU_ENTRY_ID.exportArchive,
          label: "Arden archive",
          run: () => handlers.export("archive")
        },
        {
          id: SESSION_MENU_ENTRY_ID.exportMarkdown,
          label: "Markdown",
          run: () => handlers.export("markdown")
        },
        {
          id: SESSION_MENU_ENTRY_ID.exportJson,
          label: "JSON",
          run: () => handlers.export("json")
        },
        {
          id: SESSION_MENU_ENTRY_ID.exportJsonl,
          label: "JSONL",
          run: () => handlers.export("jsonl")
        }
      ]
    },
    { id: SESSION_MENU_ENTRY_ID.dividerChange, type: "separator" },
    {
      id: SESSION_MENU_ENTRY_ID.rename,
      label: "Rename",
      disabled: !mutable,
      run: write(handlers.rename)
    },
    {
      id: SESSION_MENU_ENTRY_ID.pin,
      label: target.pinned ? "Unpin" : "Pin",
      disabled: !mutable,
      run: write(handlers.togglePin)
    },
    ...(targets.length > 0
      ? [{ id: SESSION_MENU_ENTRY_ID.move, label: "Move to", children: targets }]
      : []),
    { id: SESSION_MENU_ENTRY_ID.dividerDanger, type: "separator" },
    {
      id: SESSION_MENU_ENTRY_ID.archive,
      label: "Archive",
      disabled: !mutable,
      tone: "danger",
      run: write(handlers.archive)
    }
  ];
}
