import type { InboxItem, InboxPlanLimitReached } from "@arden-hq/protocol/inbox";

export const INBOX_ITEM_SOURCE = {
  approval: "approval",
  question: "question",
  failure: "failure",
  incident: "incident",
  blockedTask: "blocked_task",
  planLimit: "plan_limit"
} as const satisfies Record<string, InboxItem["source"]>;

export const INBOX_PLAN_LIMIT_ITEM_LEVEL = {
  background: "background",
  arden: "arden",
  usedUp: "used_up"
} as const satisfies Record<string, InboxPlanLimitReached["level"]>;
