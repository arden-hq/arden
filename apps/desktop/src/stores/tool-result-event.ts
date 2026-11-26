import type { ServerEvent } from "@arden-hq/protocol";

export type ToolResultEvent = Extract<ServerEvent, { readonly type: "TOOL_CALL_RESULT" }>;
