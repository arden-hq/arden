import {
  INTERACTION_KIND,
  INTERACTION_SOURCE,
  ROLE,
  TOOL_EXECUTION,
  type InteractionKind,
  type InteractionOutcome,
  type InteractionSource,
  type ToolExecution
} from "@arden-hq/std/message-vocabulary"

export {
  TOOL_EXECUTION,
  type InteractionKind,
  type InteractionOutcome,
  type InteractionSource,
  type ToolExecution
}

export type JsonPrimitive = string | number | boolean | null
export type JsonValue =
  | JsonPrimitive
  | ReadonlyArray<JsonValue>
  | { readonly [key: string]: JsonValue }
export type JsonObject = Readonly<Record<string, JsonValue>>
export type Metadata = Readonly<Record<string, unknown>>
export type MaybePromise<A> = A | PromiseLike<A>
export type JsonSchema = Readonly<Record<string, unknown>>
export type ProviderState = Readonly<Record<string, JsonValue>>

// Standard Schema v1 — vendored type-only interface (https://standardschema.dev).
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": StandardSchemaV1.Props<Input, Output>
}
export declare namespace StandardSchemaV1 {
  export interface Props<Input = unknown, Output = Input> {
    readonly version: 1
    readonly vendor: string
    readonly validate: (value: unknown) => Result<Output> | Promise<Result<Output>>
    readonly types?: Types<Input, Output> | undefined
  }
  export type Result<Output> = SuccessResult<Output> | FailureResult
  export interface SuccessResult<Output> {
    readonly value: Output
    readonly issues?: undefined
  }
  export interface FailureResult {
    readonly issues: ReadonlyArray<Issue>
  }
  export interface Issue {
    readonly message: string
    readonly path?: ReadonlyArray<PropertyKey | PathSegment> | undefined
  }
  export interface PathSegment {
    readonly key: PropertyKey
  }
  export interface Types<Input = unknown, Output = Input> {
    readonly input: Input
    readonly output: Output
  }
  export type InferInput<S extends StandardSchemaV1> = NonNullable<S["~standard"]["types"]>["input"]
  export type InferOutput<S extends StandardSchemaV1> = NonNullable<
    S["~standard"]["types"]
  >["output"]
}

export const CONTENT_BLOCK_TYPE = {
  text: "text",
  image: "image",
  audio: "audio",
  context: "context"
} as const
export type ContentBlockType = (typeof CONTENT_BLOCK_TYPE)[keyof typeof CONTENT_BLOCK_TYPE]

export interface TextContent {
  readonly type: typeof CONTENT_BLOCK_TYPE.text
  readonly text: string
}
export interface ImageContent {
  readonly type: typeof CONTENT_BLOCK_TYPE.image
  readonly media_type: string
  readonly data: string
}
export interface AudioContent {
  readonly type: typeof CONTENT_BLOCK_TYPE.audio
  readonly media_type: string
  readonly data: string
}
export interface ContextContent {
  readonly type: typeof CONTENT_BLOCK_TYPE.context
  readonly content_type: string
  readonly content?: string | null
  readonly metadata?: Readonly<Record<string, string>> | null
}
export type ContentBlock = TextContent | ImageContent | AudioContent | ContextContent
export type ModelContentBlock = ContentBlock

export interface FunctionCall {
  readonly name: string
  readonly arguments: string
}

export const TOOL_CALL_TYPE = { function: "function" } as const
export type ToolCallType = (typeof TOOL_CALL_TYPE)[keyof typeof TOOL_CALL_TYPE]

export interface ToolCall {
  readonly async?: boolean
  readonly id: string
  readonly type: ToolCallType
  readonly function: FunctionCall
  readonly started_at?: number
  readonly parent_id?: string | null
  readonly display_title?: string
}

export const ASSISTANT_TEXT_PHASE = {
  commentary: "commentary",
  finalAnswer: "final_answer"
} as const
export type AssistantTextPhase = (typeof ASSISTANT_TEXT_PHASE)[keyof typeof ASSISTANT_TEXT_PHASE]

export interface InteractionActor extends JsonObject {
  readonly source: InteractionSource
  readonly id: string
  readonly name?: string
}
export interface InteractionRecipient extends JsonObject {
  readonly source: typeof INTERACTION_SOURCE.agent
  readonly id: string
}
export interface InteractionReference extends JsonObject {
  readonly type: "message" | "run" | "tool_call" | "workflow"
  readonly id: string
}
export interface ReplyContext extends JsonObject {
  readonly messageId: string
  readonly role: typeof ROLE.user | typeof ROLE.assistant
  readonly content: string
}

export const ASSISTANT_OUTPUT_PART_TYPE = {
  reasoning: "reasoning",
  text: "text",
  toolCall: "tool_call"
} as const
export type AssistantOutputPartType =
  (typeof ASSISTANT_OUTPUT_PART_TYPE)[keyof typeof ASSISTANT_OUTPUT_PART_TYPE]
export type ReadablePartType = Exclude<
  AssistantOutputPartType,
  typeof ASSISTANT_OUTPUT_PART_TYPE.toolCall
>

export interface ReasoningOutputPart {
  readonly type: typeof ASSISTANT_OUTPUT_PART_TYPE.reasoning
  readonly text: string
}
export interface TextOutputPart {
  readonly type: typeof ASSISTANT_OUTPUT_PART_TYPE.text
  readonly text: string
  readonly phase?: AssistantTextPhase
}
export interface ToolCallOutputPart {
  readonly type: typeof ASSISTANT_OUTPUT_PART_TYPE.toolCall
  readonly tool_call_id: string
  readonly execution: ToolExecution
}
export type ReadableOutputPart = ReasoningOutputPart | TextOutputPart
export type AssistantOutputPart = ReadableOutputPart | ToolCallOutputPart

interface MessageFields extends Metadata {
  readonly message_id?: string
  readonly client_id?: string
}
export interface AsyncToolLaunch {
  readonly call_id: string
}
export interface SystemMessage extends MessageFields {
  readonly role: typeof ROLE.system
  readonly content: string | ReadonlyArray<Metadata>
}
interface DeveloperMessage extends MessageFields {
  readonly role: typeof ROLE.developer
  readonly content: string | ReadonlyArray<Metadata>
  readonly loaded_tools?: ReadonlyArray<string>
  readonly loaded_tool_declarations?: ReadonlyArray<ToolDeclaration>
  readonly added_tools?: ReadonlyArray<string>
  readonly removed_tools?: ReadonlyArray<string>
  readonly deferred_catalog?: true
  readonly deferred_catalog_names?: ReadonlyArray<string>
}
export interface UserMessage extends MessageFields {
  readonly role: typeof ROLE.user
  readonly content?: string | null | ReadonlyArray<Metadata>
  readonly replyTo?: ReplyContext | ReadonlyArray<ReplyContext>
}
export type InteractionMessage = MessageFields & {
  readonly role: typeof ROLE.interaction
  readonly from: InteractionActor
  readonly to?: InteractionRecipient
  readonly content: string | ReadonlyArray<Metadata>
  readonly preview?: string
  readonly caused_by?: InteractionReference
  readonly rejected_message_ids?: ReadonlyArray<string>
} & (
    | { readonly kind: Exclude<InteractionKind, "completion"> }
    | { readonly kind: typeof INTERACTION_KIND.completion; readonly outcome: InteractionOutcome }
  )
export interface AssistantMessage extends MessageFields {
  readonly role: typeof ROLE.assistant
  readonly content?: string | null | ReadonlyArray<Metadata>
  readonly tool_calls?: ReadonlyArray<ToolCall>
  readonly provider_tool_calls?: ReadonlyArray<ProviderToolCall> | null
  readonly reasoning_content?: string | null
  readonly output_parts?: ReadonlyArray<AssistantOutputPart>
  readonly provider_state?: ProviderState
  readonly origin?: MessageOrigin
  readonly stopped?: true
  readonly private_text?: true
}
export interface HandoffMessage extends MessageFields {
  readonly role: typeof ROLE.handoff
  readonly content: string | ReadonlyArray<Metadata>
}
export interface ToolResultMessage extends MessageFields {
  readonly role: typeof ROLE.tool
  readonly tool_call_id: string
  readonly content: string
  readonly async_tool_launch?: AsyncToolLaunch
  readonly model_content?: ReadonlyArray<ContentBlock>
}
export type ChatMessage =
  | SystemMessage
  | DeveloperMessage
  | UserMessage
  | InteractionMessage
  | AssistantMessage
  | HandoffMessage
  | ToolResultMessage
export type ModelMessage = ChatMessage
export type Role = ChatMessage["role"]

export interface ProviderToolCall {
  readonly id: string
  readonly name: string
  readonly arguments?: Readonly<Record<string, JsonValue>>
  readonly result?: string
  readonly done?: boolean
  readonly loaded_tool_names?: ReadonlyArray<string>
  readonly loaded_tool_declarations?: ReadonlyArray<ToolDeclaration>
  readonly source_refs?: ReadonlyArray<JsonObject>
}
export interface MessageOrigin {
  readonly provider: string
  readonly api: string
  readonly model: string
  readonly requested_model: string
}
export type MessageIdMinter = (
  kind: ReadablePartType,
  position: { readonly turn: number; readonly fragment: number; readonly index: number }
) => string

export const HISTORY_CHANGE_KIND = { append: "append", replace: "replace" } as const
export type HistoryChange =
  | {
      readonly kind: typeof HISTORY_CHANGE_KIND.append
      readonly revision: number
      readonly start: number
      readonly messages: ReadonlyArray<ChatMessage>
    }
  | {
      readonly kind: typeof HISTORY_CHANGE_KIND.replace
      readonly revision: number
      readonly messages: ReadonlyArray<ChatMessage>
    }

export type EndsTurn = boolean | { readonly argument: string; readonly equals: string | boolean }
export const callEndsTurn = (
  meta: { readonly ends_turn?: EndsTurn } | undefined,
  args: Readonly<Record<string, unknown>>
): boolean => {
  const rule = meta?.ends_turn
  if (rule === undefined || typeof rule === "boolean") return rule === true
  return args[rule.argument] === rule.equals
}
export const mayEndTurn = (meta: { readonly ends_turn?: EndsTurn } | undefined): boolean =>
  meta?.ends_turn !== undefined && meta.ends_turn !== false

export const ENDS_TURN_TEXT = { result: "result", none: "none" } as const
export type EndsTurnText = (typeof ENDS_TURN_TEXT)[keyof typeof ENDS_TURN_TEXT]

export interface ToolInputSource {
  readonly input: string
  readonly tools: ReadonlyArray<string>
}
export interface ToolMeta {
  readonly background?: boolean
  readonly foreground_budget_ms?: number
  readonly detached?: boolean
  readonly name: string
  readonly hosted?: boolean
  readonly changes_state?: boolean
  readonly concurrency_group?: string | null
  readonly ends_turn?: EndsTurn
  readonly ends_turn_text?: EndsTurnText
  readonly batch_ends_turn?: boolean
  readonly deferred?: boolean
  readonly direct_only?: boolean
  readonly group?: string
  readonly input_sources?: ReadonlyArray<ToolInputSource>
  readonly host?: Metadata
}
export interface ToolEntry {
  readonly description: string
  readonly parameters: JsonSchema
  readonly meta: ToolMeta
}
export interface ToolDeclaration {
  readonly name: string
  readonly description: string
  readonly parameters: JsonSchema
  readonly hosted?: boolean
  readonly async?: boolean
  readonly direct_only?: boolean
  readonly group?: string
}
export interface ToolSearchResult {
  readonly tools: ReadonlyArray<ToolDeclaration>
  readonly matched: ReadonlyArray<string>
  readonly alreadyLoaded: ReadonlyArray<string>
}
export interface ToolSearch {
  readonly description: string
  readonly catalogListing: string
  readonly parameters: JsonSchema
  readonly search: (input: {
    readonly query: string
    readonly limit?: number
    readonly includeLoaded?: boolean
  }) => ToolSearchResult
  readonly lookup: (names: ReadonlyArray<string>) => ReadonlyArray<ToolDeclaration>
}
export interface ToolResult {
  readonly content: string
  readonly preview: string
  readonly is_error?: boolean
  readonly retryable?: boolean | null
  readonly data?: JsonObject | null
  readonly message_extras?: Metadata
  readonly host?: Metadata
  readonly model_content?: ReadonlyArray<ContentBlock>
}
export type ToolArgumentErrorCode = "invalid_tool_arguments" | "unavailable_tool"
export interface ToolArgumentError {
  readonly code: ToolArgumentErrorCode
  readonly message: string
}
export interface PendingToolCall {
  readonly toolCall: ToolCall
  readonly name: string
  readonly args: Readonly<Record<string, unknown>>
  readonly displayTitle?: string
  readonly argumentError?: ToolArgumentError
}
export interface ToolApprovalEdits {
  readonly requested: JsonObject
  readonly arguments: JsonObject
}
export interface ToolApprovalContext {
  readonly requestedToolCallId?: string
  readonly approved: true
  readonly reviewer?: true
  readonly feedback: string | null
  readonly grantStanding?: boolean
  readonly data?: JsonObject
  readonly edited?: ToolApprovalEdits
  readonly alternative?: "draft"
}
export interface ToolProgressUpdate {
  readonly message: string
  readonly data?: Readonly<Record<string, unknown>>
}
export type ToolPhase = "waiting" | "executing"
export interface ToolCallRequest {
  readonly name: string
  readonly args: Readonly<Record<string, unknown>>
  readonly toolCallId: string
  readonly approval?: ToolApprovalContext
  readonly signal?: AbortSignal
  readonly messages?: ReadonlyArray<ChatMessage>
  readonly emit?: (update: ToolProgressUpdate) => void
  readonly beforeExecute?: () => Promise<ToolResult | undefined>
  readonly phase?: (phase: ToolPhase) => void
  readonly backgrounded?: Promise<void>
}
export interface HeldToolCall {
  readonly toolCallId: string
  readonly lock: {
    readonly group: string
    readonly mode: "read" | "write" | "ordered_write"
  }
  readonly result: Promise<ToolResult | undefined>
  readonly stop: () => void
}
export interface ToolDisplayTitle {
  readonly argument: string
  readonly maxLength: number
}
export interface Toolset {
  readonly displayTitle?: ToolDisplayTitle
  readonly entries: () => MaybePromise<ReadonlyArray<ToolEntry>>
  readonly metadata?: (name: string) => MaybePromise<ToolMeta | undefined>
  readonly loadedNames: () => MaybePromise<ReadonlySet<string>>
  readonly load: (names: ReadonlySet<string>) => MaybePromise<void>
  readonly seedLoadedNames?: (names: ReadonlySet<string>) => MaybePromise<void>
  readonly execute: (request: ToolCallRequest) => MaybePromise<ToolResult>
  readonly settleRefusal?: (
    request: ToolCallRequest,
    result: ToolResult
  ) => MaybePromise<ToolResult>
  readonly decorateResult?: (request: ToolCallRequest, result: ToolResult) => ToolResult
}
export type ToolCallNext = (request: ToolCallRequest) => MaybePromise<ToolResult>
export type ToolCallMiddleware = (
  request: ToolCallRequest,
  next: ToolCallNext
) => MaybePromise<ToolResult>

export const ToolChoice = { AUTO: "auto", NONE: "none", REQUIRED: "required" } as const
export type ToolChoice = (typeof ToolChoice)[keyof typeof ToolChoice]

export const FinishReason = {
  STOP: "stop",
  TOOL_CALLS: "tool_calls",
  LENGTH: "length",
  CONTENT_FILTER: "content_filter"
} as const
export type FinishReason = (typeof FinishReason)[keyof typeof FinishReason]

export interface Usage {
  readonly prompt_tokens: number
  readonly completion_tokens: number
  readonly cache_read_tokens: number
  readonly cache_write_tokens: number
  readonly cost: number | undefined
  readonly initial_input_tokens?: number
}
export const usageInputTokens = (usage: Partial<Usage>): number =>
  usage.initial_input_tokens ??
  (usage.prompt_tokens ?? 0) + (usage.cache_read_tokens ?? 0) + (usage.cache_write_tokens ?? 0)
export const addCost = (left: number | undefined, right: number | undefined): number | undefined =>
  left === undefined || right === undefined ? undefined : left + right

export const MODEL_STREAM_ITEM_TAG = {
  textDelta: "TextDelta",
  reasoningDelta: "ReasoningDelta",
  toolCallDelta: "ToolCallDelta",
  outputItemReady: "OutputItemReady",
  providerToolCall: "ProviderToolCall",
  providerStreamRetry: "ProviderStreamRetry",
  completed: "Completed"
} as const
export type ModelStreamItemTag = (typeof MODEL_STREAM_ITEM_TAG)[keyof typeof MODEL_STREAM_ITEM_TAG]

export interface TextContentDelta {
  readonly _tag: typeof MODEL_STREAM_ITEM_TAG.textDelta
  readonly content: string
}
export interface ReasoningContentDelta {
  readonly _tag: typeof MODEL_STREAM_ITEM_TAG.reasoningDelta
  readonly content: string
}
export interface ToolCallStreamDelta {
  readonly _tag: typeof MODEL_STREAM_ITEM_TAG.toolCallDelta
  readonly index: number
  readonly tool_id?: string | null
  readonly name?: string | null
  readonly arguments_delta?: string | null
  readonly done?: boolean
}
export interface OutputItemReady {
  readonly _tag: typeof MODEL_STREAM_ITEM_TAG.outputItemReady
  readonly message: ProviderMessage
}
export interface ProviderToolCallDelta {
  readonly _tag: typeof MODEL_STREAM_ITEM_TAG.providerToolCall
  readonly call: ProviderToolCall
}
export interface ProviderStreamRetry {
  readonly _tag: typeof MODEL_STREAM_ITEM_TAG.providerStreamRetry
  readonly attempt: number
  readonly maxAttempts: number
  readonly delayMs?: number
  readonly reason?: string
}
export interface ProviderMessage {
  readonly role: typeof ROLE.assistant
  readonly content: string | null
  readonly tool_calls: ReadonlyArray<ToolCall> | null
  readonly reasoning_content: string | null
  readonly provider_tool_calls?: ReadonlyArray<ProviderToolCall> | null
  readonly output_parts?: ReadonlyArray<AssistantOutputPart> | null
  readonly provider_state?: ProviderState
  readonly origin?: MessageOrigin
}
export interface CompletionResponse {
  readonly _tag: typeof MODEL_STREAM_ITEM_TAG.completed
  readonly continuation?: boolean
  readonly has_final_answer?: boolean
  readonly message: ProviderMessage
  readonly finish_reason: FinishReason | null
  readonly usage: Partial<Usage> & Pick<Usage, "completion_tokens">
  readonly model: string
  readonly service_tier?: string
}
export type ModelStreamItem =
  | TextContentDelta
  | ReasoningContentDelta
  | ToolCallStreamDelta
  | OutputItemReady
  | ProviderToolCallDelta
  | ProviderStreamRetry
  | CompletionResponse
export type ModelSource<A> =
  | Iterable<A>
  | AsyncIterable<A>
  | PromiseLike<Iterable<A> | AsyncIterable<A>>
export interface ResponseFormat {
  readonly name: string
  readonly schema: JsonSchema
}
export interface ModelProviderRequest {
  readonly steering?: { readonly take: () => Promise<ReadonlyArray<UserMessage>> }
  readonly messages: ReadonlyArray<ChatMessage>
  readonly renderInteraction: (message: InteractionMessage, form: "native" | "text") => string
  readonly model: string
  readonly maxOutputTokens?: number
  readonly tools: ReadonlyArray<ToolDeclaration>
  readonly deferredTools: ReadonlyArray<ToolDeclaration>
  readonly toolSearch?: ToolSearch
  readonly toolChoice: ToolChoice
  readonly reasoningEffort?: string
  readonly serviceTier?: ServiceTier
  readonly cacheScope?: string
  readonly cacheTtl?: CacheTtl
  readonly responseFormat?: ResponseFormat
  readonly signal?: AbortSignal
}

export const MODEL_PROVIDER_PROTOCOL = 2
export interface ModelProviderSession {
  readonly stream: ModelProvider["stream"]
  readonly close: () => MaybePromise<void>
}
export interface ModelProvider {
  readonly protocolVersion: typeof MODEL_PROVIDER_PROTOCOL
  readonly openSession?: () => MaybePromise<ModelProviderSession>
  readonly capabilities?: (model: string) => MaybePromise<ModelCapabilities>
  readonly stream: (request: ModelProviderRequest) => ModelSource<ModelStreamItem>
}

export const DELIVERY_MODE = { native: "native", message: "message" } as const
export type DeliveryMode = (typeof DELIVERY_MODE)[keyof typeof DELIVERY_MODE]
export const STEERING_MODE = { native: "native", boundary: "boundary" } as const
export type SteeringMode = (typeof STEERING_MODE)[keyof typeof STEERING_MODE]
export const STRUCTURED_OUTPUT_SUPPORT = { none: "none", native: "native" } as const
export type StructuredOutputSupport =
  (typeof STRUCTURED_OUTPUT_SUPPORT)[keyof typeof STRUCTURED_OUTPUT_SUPPORT]
export const TOOL_SEARCH_MODE = { client: "client", none: "none" } as const
export type ToolSearchMode = (typeof TOOL_SEARCH_MODE)[keyof typeof TOOL_SEARCH_MODE]
export const REASONING_EFFORT = {
  none: "none",
  minimal: "minimal",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
  ultra: "ultra"
} as const
export type ReasoningEffort = (typeof REASONING_EFFORT)[keyof typeof REASONING_EFFORT]
export const SERVICE_TIER = {
  fast: "fast",
  ultrafast: "ultrafast"
} as const
export type ServiceTier = (typeof SERVICE_TIER)[keyof typeof SERVICE_TIER]
export const CACHE_TTL = {
  short: "5m",
  long: "1h"
} as const
export type CacheTtl = (typeof CACHE_TTL)[keyof typeof CACHE_TTL]

export interface ImageInputLimits {
  readonly patchSize: number
  readonly fitSide: number
  readonly fitPatches: number
  readonly maxPatches: number
}
export interface ImageInput {
  readonly limits: ImageInputLimits | undefined
}
export interface ModelCapabilities {
  readonly agentMessages?: DeliveryMode
  readonly asyncTools?: DeliveryMode
  readonly steering?: SteeringMode
  readonly hostedTools: ReadonlyArray<string>
  readonly structuredOutput: StructuredOutputSupport
  readonly toolSearch?: ToolSearchMode
  readonly outputLimit?: "sent" | "omitted"
  readonly imageInput?: ImageInput
}

export const CANONICAL_HISTORY_RESULT = {
  unchanged: "unchanged",
  append: "append",
  replace: "replace"
} as const
export type CanonicalHistoryResultKind =
  (typeof CANONICAL_HISTORY_RESULT)[keyof typeof CANONICAL_HISTORY_RESULT]
export interface CanonicalHistoryContext {
  readonly step: number
  readonly messages: ReadonlyArray<ChatMessage>
  readonly model: string
  readonly toolChoice: ToolChoice
  readonly reasoningEffort?: string
  readonly serviceTier?: ServiceTier
  readonly previousResponse: CompletionResponse | null
  readonly contextOverflow?: true
}
export type CanonicalHistoryStepResult =
  | { readonly kind: typeof CANONICAL_HISTORY_RESULT.unchanged; readonly toolChoice?: ToolChoice }
  | {
      readonly kind: typeof CANONICAL_HISTORY_RESULT.append
      readonly messages: ReadonlyArray<ChatMessage>
      readonly toolChoice?: ToolChoice
    }
  | {
      readonly kind: typeof CANONICAL_HISTORY_RESULT.replace
      readonly messages: ReadonlyArray<ChatMessage>
      readonly overflowAnswered?: true
      readonly toolChoice?: ToolChoice
    }
export type CanonicalHistoryStep = (
  context: CanonicalHistoryContext
) => MaybePromise<CanonicalHistoryStepResult>
export interface ModelRequest {
  readonly step: number
  readonly messages: ReadonlyArray<ChatMessage>
  readonly model: string
  readonly maxOutputTokens?: number
  readonly tools: ReadonlyArray<ToolDeclaration>
  readonly deferredTools: ReadonlyArray<ToolDeclaration>
  readonly toolChoice: ToolChoice
  readonly reasoningEffort?: string
  readonly serviceTier?: ServiceTier
  readonly cacheScope?: string
  readonly cacheTtl?: CacheTtl
  readonly responseFormat?: ResponseFormat
  readonly previousResponse: CompletionResponse | null
}
export type ModelRequestProjection = (request: ModelRequest) => MaybePromise<ModelRequest>

export const StopReason = {
  END_TURN: "end_turn",
  MAX_ITERATIONS: "max_iterations",
  MAX_TOOL_CALLS: "max_tool_calls",
  NO_PROGRESS: "no_progress",
  MAX_OUTPUT_LENGTH: "max_output_length",
  CANCELLED: "cancelled",
  PAUSED: "paused"
} as const
export type StopReason = (typeof StopReason)[keyof typeof StopReason]

export const AGENT_EVENT_TAG = {
  textStarted: "TextStarted",
  textEnded: "TextEnded",
  textPhaseResolved: "TextPhaseResolved",
  textDelta: "TextDelta",
  reasoningStarted: "ReasoningStarted",
  reasoningDelta: "ReasoningDelta",
  reasoningEnded: "ReasoningEnded",
  modelStreamRetry: "ModelStreamRetry",
  inputTaken: "InputTaken",
  modelResponseReset: "ModelResponseReset",
  finalTextSuperseded: "FinalTextSuperseded",
  toolInputStarted: "ToolInputStarted",
  toolInputDelta: "ToolInputDelta",
  toolInputEnded: "ToolInputEnded",
  toolStarted: "ToolStarted",
  toolPaused: "ToolPaused",
  toolProgress: "ToolProgress",
  toolCompleted: "ToolCompleted"
} as const
export type AgentEventTag = (typeof AGENT_EVENT_TAG)[keyof typeof AGENT_EVENT_TAG]

export interface EventBase {
  readonly depth?: number
  readonly parent_id?: string | null
  readonly timestamp?: number
}
export interface TextStarted extends EventBase {
  readonly _tag: typeof AGENT_EVENT_TAG.textStarted
  readonly message_id: string
  readonly record_id: string
}
export interface TextEnded extends EventBase {
  readonly _tag: typeof AGENT_EVENT_TAG.textEnded
  readonly message_id: string
  readonly content: string
}
export interface TextPhaseResolved extends EventBase {
  readonly _tag: typeof AGENT_EVENT_TAG.textPhaseResolved
  readonly message_id: string
  readonly phase: AssistantTextPhase
}
export interface TextDelta extends EventBase {
  readonly _tag: typeof AGENT_EVENT_TAG.textDelta
  readonly content: string
  readonly message_id: string | null
}
export interface ReasoningStarted extends EventBase {
  readonly _tag: typeof AGENT_EVENT_TAG.reasoningStarted
  readonly message_id: string
  readonly record_id: string
}
export interface ReasoningDelta extends EventBase {
  readonly _tag: typeof AGENT_EVENT_TAG.reasoningDelta
  readonly message_id: string
  readonly content: string
}
export interface ReasoningEnded extends EventBase {
  readonly _tag: typeof AGENT_EVENT_TAG.reasoningEnded
  readonly message_id: string
}
export interface ModelStreamRetry extends EventBase {
  readonly _tag: typeof AGENT_EVENT_TAG.modelStreamRetry
  readonly attempt: number
  readonly max_attempts: number
}
export interface InputTaken extends EventBase {
  readonly _tag: typeof AGENT_EVENT_TAG.inputTaken
}
export interface ModelResponseReset extends EventBase {
  readonly _tag: typeof AGENT_EVENT_TAG.modelResponseReset
  readonly message_ids: ReadonlyArray<string>
  readonly tool_call_ids: ReadonlyArray<string>
}
export interface FinalTextSuperseded extends EventBase {
  readonly _tag: typeof AGENT_EVENT_TAG.finalTextSuperseded
  readonly message_ids: ReadonlyArray<string>
  readonly correction_message_id: string
}
export interface ToolInputStarted extends EventBase {
  readonly _tag: typeof AGENT_EVENT_TAG.toolInputStarted
  readonly tool_id: string
  readonly name: string
  readonly host: Metadata
  readonly message_id?: string
}
export interface ToolInputDelta extends EventBase {
  readonly _tag: typeof AGENT_EVENT_TAG.toolInputDelta
  readonly tool_id: string
  readonly delta: string
}
export interface ToolInputEnded extends EventBase {
  readonly _tag: typeof AGENT_EVENT_TAG.toolInputEnded
  readonly tool_id: string
}
export interface ToolStarted extends EventBase {
  readonly _tag: typeof AGENT_EVENT_TAG.toolStarted
  readonly tool_id: string
  readonly name: string
  readonly args: Readonly<Record<string, unknown>>
  readonly host: Metadata
  readonly execution?: ToolExecution
}
export interface ToolPaused extends EventBase {
  readonly _tag: typeof AGENT_EVENT_TAG.toolPaused
  readonly tool_id: string
  readonly name: string
  readonly args: Readonly<Record<string, unknown>>
  readonly reason: string
  readonly detail: string
}
export interface ToolProgress extends EventBase {
  readonly _tag: typeof AGENT_EVENT_TAG.toolProgress
  readonly tool_call_id: string
  readonly name: string
  readonly message: string
  readonly data?: Readonly<Record<string, unknown>>
}
export interface ToolCompleted extends EventBase {
  readonly _tag: typeof AGENT_EVENT_TAG.toolCompleted
  readonly tool_id: string
  readonly name: string
  readonly result: string
  readonly preview: string
  readonly duration_ms: number
  readonly is_error: boolean
  readonly data: JsonObject | null
  readonly retryable: boolean | null
  readonly message_extras: Metadata
  readonly host: Metadata
  readonly execution?: ToolExecution
  readonly model_content: ReadonlyArray<ContentBlock>
  readonly ends_turn: boolean
}
export type AgentEvent =
  | TextStarted
  | TextEnded
  | TextPhaseResolved
  | TextDelta
  | ReasoningStarted
  | ReasoningDelta
  | ReasoningEnded
  | ModelStreamRetry
  | InputTaken
  | ModelResponseReset
  | FinalTextSuperseded
  | ToolInputStarted
  | ToolInputDelta
  | ToolInputEnded
  | ToolStarted
  | ToolProgress
  | ToolPaused
  | ToolCompleted

export interface PendingToolRequest {
  readonly tool_call_id: string
  readonly name: string
  readonly args: Readonly<Record<string, unknown>>
  readonly reason: string
  readonly detail: string
}
export interface Result {
  readonly text: string
  readonly object?: unknown
  readonly stop_reason: StopReason
  readonly steps: number
  readonly usage: Usage
  readonly last_input_tokens: number | null
  readonly duration_ms: number
  readonly tool_time_ms: number
  readonly paused_tools: ReadonlyArray<PendingToolRequest>
  readonly messages: ReadonlyArray<ChatMessage>
}
export type AgentStreamEvent = AgentEvent | Result

export interface AgentHooks {
  readonly onCheckpoint?: (
    messages: ReadonlyArray<ChatMessage>,
    change: HistoryChange
  ) => MaybePromise<void>
  readonly onResponse?: (
    response: CompletionResponse,
    messages: ReadonlyArray<ChatMessage>,
    change: HistoryChange
  ) => MaybePromise<void>
  readonly onStepFinish?: (
    step: number,
    response: CompletionResponse | null,
    messages: ReadonlyArray<ChatMessage>,
    change: HistoryChange
  ) => MaybePromise<void>
  readonly onError?: (cause: unknown) => MaybePromise<void>
  readonly onFinish?: (
    text: string,
    steps: number,
    messages: ReadonlyArray<ChatMessage>
  ) => MaybePromise<void>
  readonly hasPendingInput?: () => MaybePromise<boolean>
  readonly isOwnerMessage?: (message: ChatMessage) => boolean
  readonly getPendingMessages?: () => MaybePromise<ReadonlyArray<ChatMessage>>
  readonly waitForPendingMessages?: (signal: AbortSignal) => Promise<void>
  readonly recoverToolCalls?: (
    calls: ReadonlyArray<PendingToolCall>
  ) => MaybePromise<ReadonlyMap<string, ToolResult>>
  readonly holdBackgroundCalls?: (calls: ReadonlyArray<HeldToolCall>) => MaybePromise<void>
  readonly claimBackgroundCalls?: (
    toolCallIds: ReadonlyArray<string>
  ) => MaybePromise<ReadonlyMap<string, HeldToolCall>>
  readonly checkFinalText?: (text: string) => MaybePromise<string | undefined>
}
export interface RunPolicy {
  readonly fallbackResultText?: (messages: ReadonlyArray<ChatMessage>, reason: StopReason) => string
}
