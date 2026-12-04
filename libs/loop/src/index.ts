export { pendingBackgroundCalls } from "./agent/background-tools.js"
export { isConversationalInput, isHumanMessage, replyContexts } from "./agent/history.js"
export type { InputEnvelope } from "./agent/history.js"
export { makeAgent } from "./agent/agent.js"
export type {
  Agent,
  AgentConfig,
  AgentConfigInput,
  AgentInvocationOptions,
  AgentOptions
} from "./agent/agent.js"
export { resolveModelCapabilities } from "./agent/support.js"
export type { AgentOutputOptions } from "./agent/support.js"
export * from "./errors.js"
export * from "./contracts/index.js"
export { decodeMessage } from "./internal/validate.js"
export {
  createTool,
  createToolset,
  INVALID_ARGUMENTS_OUTCOME,
  TOOL_APPROVAL_DECISION,
  TOOL_APPROVAL_POLICY
} from "./tools/tool.js"
export type {
  CreateToolsetOptions,
  JsonSchemaConverter,
  LoopToolMetadata,
  Tool,
  ToolApprovalCall,
  ToolApprovalDecision,
  ToolApprovalGate,
  ToolApprovalPolicy,
  ToolApprovalPrompt,
  ToolContext,
  ToolDefinition,
  ToolExecuteOptions,
  ToolMetadata,
  ToolResultOutput
} from "./tools/tool.js"
export {
  DEFAULT_TRUNCATE_MAX_BYTES,
  DEFAULT_TRUNCATE_MAX_LINES,
  truncateToolResult
} from "./tools/truncate.js"
export type { TruncateToolResultOptions } from "./tools/truncate.js"
export { splitToolArguments } from "./tools/dispatch.js"
export { searchToolCatalog, type ToolSearchCatalogEntry } from "./tools/search.js"
export {
  renderJsonSchemaToTs,
  renderToolSignature,
  type RenderJsonSchemaToTsOptions,
  type ToolSignatureInput
} from "./tools/ts-signature.js"
export { makeFairReadWriteLock } from "./internal/concurrency.js"
