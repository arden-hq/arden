import type {
  AgentConfigInput,
  AgentHooks,
  AgentOptions,
  AgentOutputOptions,
  CompletionResponse,
  ImageInput,
  ModelProviderRequest,
  ToolMeta,
  Toolset
} from "@arden-hq/loop"
import type { GlobalInstructionSnapshot } from "../context/global-instructions.js"
import type {
  LocalInstructionManifestEntry,
  LocalInstructionSnapshot
} from "../context/local-instructions.js"
import type { RuntimeContext } from "../context/runtime-update.js"
import type { LocalTargetKind } from "../execution/local-target.js"
import type { ModelDefinition } from "../models/host.js"
import type { SessionModelProvider } from "../models/provider.js"
import type { AutomationId } from "../persistence/automations/model.js"
import type { ChatRunnerInput, ChatRunnerMessage, ServerToolRun } from "./runner-contract.js"
import type { ContextVmLoopPort } from "./context-vm-step.js"

export interface CompletedModelRequest {
  readonly sessionId: string
  readonly request: ModelProviderRequest
  readonly response: CompletionResponse
  readonly startedAt: number
}

export interface OrphanToolOutput {
  readonly callId: string
  readonly messageId: string | undefined
}

export type LocalInstructionLoader = (input: {
  readonly sessionId: string
  readonly runId: string
  readonly signal: AbortSignal
  readonly target?: string
  readonly targetKind?: LocalTargetKind
}) => PromiseLike<LocalInstructionSnapshot | undefined>

type LocalInstructionRecorder = (input: {
  readonly runId: string
  readonly sources: ReadonlyArray<LocalInstructionManifestEntry>
}) => PromiseLike<void>

type LoopChatRunnerAgentOptions = Omit<AgentOptions, "provider" | "toolset" | "hooks"> & {
  readonly hooks?: Omit<
    AgentHooks,
    "getPendingMessages" | "hasPendingInput" | "waitForPendingMessages" | "recoverToolCalls"
  >
}

export const LOOP_COMPACTION_RESULT = {
  unchanged: "unchanged",
  replacement: "replacement",
  retryableError: "retryable_error"
} as const

export type LoopChatCompactionResult =
  | { readonly kind: typeof LOOP_COMPACTION_RESULT.unchanged }
  | {
      readonly kind: typeof LOOP_COMPACTION_RESULT.replacement
      readonly messages: ReadonlyArray<ChatRunnerMessage>
    }
  | { readonly kind: typeof LOOP_COMPACTION_RESULT.retryableError }

export interface LoopChatRunnerOptions {
  readonly provider: SessionModelProvider
  readonly onRequestComplete?: (input: CompletedModelRequest) => void
  readonly toolset:
    | Toolset
    | ((input: {
        readonly sessionId: string
        readonly runId: string
        readonly approvalMode: ChatRunnerInput["approvalMode"]
        readonly automationId: AutomationId | null
        readonly explicitMessaging: boolean
        readonly executeTool: ChatRunnerInput["tools"]["execute"]
        readonly executeDetachedTool: ChatRunnerInput["tools"]["executeDetached"]
        readonly spawnAgent: ChatRunnerInput["tools"]["spawnAgent"]
        readonly cancelAgent: ChatRunnerInput["tools"]["cancelAgent"]
        readonly sendMessage: ChatRunnerInput["tools"]["sendMessage"]
        readonly detachedRun: ChatRunnerInput["tools"]["detachedRun"]
        readonly emitToolProgress: ChatRunnerInput["tools"]["emitToolProgress"]
        readonly emitToolOutput: ChatRunnerInput["tools"]["emitToolOutput"]
        readonly declareEffectTarget: ChatRunnerInput["tools"]["declareEffectTarget"]
        readonly modelUsage: NonNullable<ServerToolRun["modelUsage"]>
        readonly imageInput?: ImageInput
      }) => Toolset | PromiseLike<Toolset>)
  readonly config?: Omit<
    AgentConfigInput,
    "model" | "reasoningEffort" | "serviceTier" | "toolCallMiddlewares" | "mintMessageId"
  >
  readonly systemPrompt?:
    | string
    | ((tools: ReadonlySet<string>, interactive: boolean) => string | PromiseLike<string>)
  readonly globalInstructions?: () =>
    | GlobalInstructionSnapshot
    | PromiseLike<GlobalInstructionSnapshot>
  readonly onGlobalInstructionsFailure?: (input: {
    readonly sessionId: string
    readonly runId: string
    readonly error: unknown
  }) => void
  readonly localTime?: () => string
  readonly todoReminder?: (input: {
    readonly sessionId: string
    readonly signal: AbortSignal
  }) => PromiseLike<string | undefined>
  readonly ownerWords?: (input: {
    readonly sessionId: string
    readonly messageIds: ReadonlyArray<string>
    readonly signal: AbortSignal
  }) => PromiseLike<ReadonlySet<string>>
  readonly systemContext?: (input: {
    readonly availableTools: ReadonlyArray<ToolMeta>
    readonly sessionId: string
    readonly runId: string
    readonly automationId: AutomationId | null
    readonly messages: ReadonlyArray<ChatRunnerMessage>
    readonly signal: AbortSignal
  }) => PromiseLike<RuntimeContext | undefined>
  readonly localInstructions?: LocalInstructionLoader
  readonly recordLocalInstructions?: LocalInstructionRecorder
  readonly localInstructionDirectories?: ReadonlyArray<string>
  readonly output?: (input: ChatRunnerInput) => Promise<AgentOutputOptions | undefined>
  readonly preloadTools?: (input: {
    readonly sessionId: string
    readonly runId: string
    readonly automationId: AutomationId | null
  }) => PromiseLike<ReadonlyArray<string>>
  readonly agentOptions?: LoopChatRunnerAgentOptions
  readonly modelContext?: (model: string) => ModelDefinition["context"] | undefined
  readonly onOrphanToolOutputs?: (input: {
    readonly sessionId: string
    readonly runId: string
    readonly orphans: ReadonlyArray<OrphanToolOutput>
  }) => void
  readonly contextVm?: ContextVmLoopPort
  readonly compact?: (input: {
    readonly sessionId: string
    readonly runId: string
    readonly model: string
    readonly reasoningEffort: string | null
    readonly messages: ReadonlyArray<ChatRunnerMessage>
    readonly inputTokens: number | null
    readonly overflow: boolean
    readonly pendingCallIds: ReadonlySet<string>
    readonly cacheOptions?: Pick<ModelProviderRequest, "cacheTtl" | "cacheScope">
    readonly signal: AbortSignal
  }) => PromiseLike<LoopChatCompactionResult>
}
