import type { MenuEntry } from "@/lib/menu/model";
import type { SessionExportFormat } from "@arden-hq/protocol/sessions";
import { copyLinkEntry } from "@/lib/menu/menuEntries";

export interface SessionMenuTarget {
  readonly publicRef: string | null;
  readonly pinned: boolean;
  readonly isSpaceConversation: boolean;
}

export interface SessionMenuHandlers {
  readonly open: () => void;
  readonly togglePin: () => void;
  readonly export: (format: SessionExportFormat) => void;
  readonly archive: () => void;
}

export function sessionMenuEntries({
  target,
  handlers
}: {
  target: SessionMenuTarget;
  handlers: SessionMenuHandlers;
}): MenuEntry[] {
  const { publicRef, isSpaceConversation } = target;
  return [
    { id: "open", label: "Open chat", run: handlers.open },
    { id: "divider:copy", type: "separator" },
    ...(publicRef !== null ? [copyLinkEntry({ kind: "session", session_ref: publicRef })] : []),
    {
      id: "export",
      label: "Export as",
      children: [
        {
          id: "export:archive",
          label: "Arden archive",
          run: () => handlers.export("archive")
        },
        {
          id: "export:markdown",
          label: "Markdown",
          run: () => handlers.export("markdown")
        },
        {
          id: "export:json",
          label: "JSON",
          run: () => handlers.export("json")
        },
        {
          id: "export:jsonl",
          label: "JSONL",
          run: () => handlers.export("jsonl")
        }
      ]
    },
    { id: "divider:change", type: "separator" },
    {
      id: "pin",
      label: target.pinned ? "Unpin" : "Pin",
      run: handlers.togglePin
    },
    ...(isSpaceConversation
      ? []
      : [
          { id: "divider:danger", type: "separator" as const },
          {
            id: "archive",
            label: "Archive",
            tone: "danger" as const,
            run: handlers.archive
          }
        ])
  ];
}
