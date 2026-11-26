import type { ToolDisplay } from "@arden-hq/protocol/tools";

export const TOOL_DISPLAY_RESULT = {
  appliedEdit: "applied_edit",
  automationCreated: "automation_created",
  savedArtifact: "saved_artifact",
  chatSent: "chat_sent",
  toolList: "tool_list"
} as const satisfies Record<string, ToolDisplay["result"]>;

export const TOOL_DISPLAY_CARD = {
  automation: "automation",
  calendar: "calendar",
  command: "command",
  fileChange: "file_change",
  siteGrant: "site_grant",
  siteSecret: "site_secret",
  vaultKeyUse: "vault_key_use",
  vaultKeyAsk: "vault_key_ask",
  vaultCardPay: "vault_card_pay",
  vaultCardFrame: "vault_card_frame",
  pagePatch: "page_patch"
} as const satisfies Record<string, ToolDisplay["card"]>;

export const TOOL_DISPLAY_ROW = {
  blocked: "blocked",
  code: "code",
  webSites: "web_sites",
  chatRead: "chat_read",
  skill: "skill",
  report: "report"
} as const satisfies Record<string, ToolDisplay["row"]>;

export const TOOL_DISPLAY_MAIL = {
  draft: "draft",
  send: "send",
  reply: "reply",
  forward: "forward"
} as const satisfies Record<string, ToolDisplay["mail"]>;

export const TOOL_DISPLAY_TRAIL = { hidden: "hidden", plan: "plan" } as const satisfies Record<
  string,
  ToolDisplay["trail"]
>;

export const TOOL_DISPLAY_REFRESH = {
  automations: "automations",
  terminals: "terminals"
} as const satisfies Record<string, ToolDisplay["refresh"]>;

export const REPORT_TOOL_EVENT = {
  blocked: "blocked",
  news: "news",
  noChange: "no_change"
} as const;

export const TOOL_DISPLAY_APP = { tour: "tour" } as const satisfies Record<
  string,
  NonNullable<ToolDisplay["app"]>
>;
