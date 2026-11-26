import type { StorageCleanupAction } from "@arden-hq/protocol/storage";

export const STORAGE_CATEGORY_ID = {
  other: "other",
  skills: "skills",
  chats: "chats",
  knowledge: "knowledge",
  agents: "agents",
  channels: "channels",
  housekeeping: "housekeeping"
} as const;

export const STORAGE_CLEANUP_ACTION_KIND = {
  deleteArchivedSession: "delete_archived_session",
  deleteInactiveSession: "delete_inactive_session"
} as const satisfies Record<string, StorageCleanupAction["kind"]>;
