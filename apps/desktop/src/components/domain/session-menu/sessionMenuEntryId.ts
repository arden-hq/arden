export const SESSION_MENU_ENTRY_ID = {
  open: "open",
  newChat: "new-chat",
  dividerCopy: "divider:copy",
  export: "export",
  exportArchive: "export:archive",
  exportMarkdown: "export:markdown",
  exportJson: "export:json",
  exportJsonl: "export:jsonl",
  dividerChange: "divider:change",
  rename: "rename",
  pin: "pin",
  move: "move",
  dividerDanger: "divider:danger",
  archive: "archive"
} as const;

type SessionMenuEntryId = (typeof SESSION_MENU_ENTRY_ID)[keyof typeof SESSION_MENU_ENTRY_ID];

export function isSessionMenuEntry(
  entry: { readonly id: string },
  id: SessionMenuEntryId
): boolean {
  return entry.id === id;
}
