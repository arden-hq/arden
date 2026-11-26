import type { PermissionRuleSubject } from "@arden-hq/protocol/permissions";
import type { SessionPermission } from "@arden-hq/protocol/permissions";
import type { PermissionRuleList } from "@arden-hq/protocol/permissions";

export const PERMISSION_RULE_SUBJECT_KIND = {
  command: "command",
  tool: "tool",
  path: "path",
  site: "site",
  connector: "connector",
  hostCommands: "host_commands",
  words: "words",
  vaultKey: "vault_key"
} as const satisfies Record<string, PermissionRuleSubject["kind"]>;

export const SESSION_PERMISSION_KIND = {
  automation: "automation",
  chat: "chat",
  inherited: "inherited"
} as const satisfies Record<string, SessionPermission["kind"]>;

export const SESSION_PERMISSION_TOOL_SCOPE = {
  none: "none",
  readOnly: "read_only",
  reports: "reports",
  browser: "browser",
  all: "all",
  space: "space",
  memoryCapture: "memory_capture",
  agentResearch: "agent_research",
  agentCode: "agent_code"
} as const;

export const NEW_PERMISSION_RULE_KIND = {
  command: "command",
  tool: "tool",
  path: "path",
  connector: "connector",
  hostCommands: "host_commands",
  words: "words"
} as const;

export const PERMISSION_RULE_LIST_KIND = {
  space: "space",
  system: "system",
  global: "global"
} as const satisfies Record<string, PermissionRuleList["kind"]>;
