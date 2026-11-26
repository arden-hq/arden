import { MCP_SIGN_IN_ACTION } from "@arden-hq/protocol/mcp";

export const CONNECTION_ACTION_LABEL = {
  connect: "Connect",
  retry: "Retry",
  manage: "Manage",
  openSkill: "Open Skill",
  signIn: MCP_SIGN_IN_ACTION,
  setUp: "Set up",
  pasteToken: "Paste token"
} as const;
export type ConnectionActionLabel =
  (typeof CONNECTION_ACTION_LABEL)[keyof typeof CONNECTION_ACTION_LABEL];
