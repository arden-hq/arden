import type {
  MobileAsk,
  MobileChange,
  MobileConversationItem,
  MobileStateLine
} from "@arden-hq/protocol/mobile";

export const MOBILE_ASK_KIND = {
  approval: "approval",
  question: "question"
} as const satisfies Record<string, MobileAsk["kind"]>;

export const MOBILE_CHANGE_KIND = {
  command: "command",
  diff: "diff",
  summary: "summary"
} as const satisfies Record<string, MobileChange["kind"]>;

export const MOBILE_DIFF_LINE_KIND = {
  context: "context",
  added: "added",
  removed: "removed"
} as const satisfies Record<
  string,
  Extract<MobileChange, { kind: "diff" }>["files"][number]["lines"][number]["kind"]
>;

export const MOBILE_CONVERSATION_ITEM_KIND = {
  user: "user",
  reply: "reply",
  handoff: "handoff",
  sender: "sender",
  sent: "sent"
} as const satisfies Record<string, MobileConversationItem["kind"]>;

export const MOBILE_STATE_LINE_TONE = {
  working: "working",
  quiet: "quiet",
  asks: "asks"
} as const satisfies Record<string, MobileStateLine["tone"]>;

export const MOBILE_FILING = { loose: "loose", space: "space" } as const satisfies Record<
  string,
  MobileAsk["space"]["kind"]
>;
