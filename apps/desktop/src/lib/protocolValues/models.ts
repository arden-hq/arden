import type { ModelResetScope } from "@arden-hq/protocol/models";

export const MODEL_RESET_SCOPE = { chat: "chat", roles: "roles" } as const satisfies Record<
  string,
  ModelResetScope
>;
