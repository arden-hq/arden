import type { NotificationLevel } from "@arden-hq/protocol/notifications";

export const NOTICE_TIER = { needsYou: "needs_you", everything: "everything" } as const;

export const NOTIFICATION_LEVEL = {
  off: "off",
  needsYou: "needs_you",
  everything: "everything"
} as const satisfies Record<string, NotificationLevel>;
