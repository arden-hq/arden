import type { ChatMessage, ToolCallRequest, ToolResult } from "@arden-hq/loop"
import { Schema } from "effect"

import type { AgentMode } from "../../sessions/agent-mode.js"
import type { ContextVmMode } from "../../persistence/context-vm/model.js"
import type { CallParent } from "../../persistence/tools/tool-roles.js"

export const APPROVAL_CONTINUATION = { caller: "caller" } as const

export interface CodeModeCallRequest {
  readonly approvalContinuation?: typeof APPROVAL_CONTINUATION.caller
  readonly beforeExecute?: ToolCallRequest["beforeExecute"]
  readonly onResult?: (result: ToolResult) => void
  readonly onSettled?: (facts: NestedCallFacts) => void
  readonly parent: CallParent
  readonly toolCallId: string
  readonly name: string
  readonly args: Readonly<Record<string, unknown>>
  readonly signal: AbortSignal
  readonly detached: boolean
  readonly messages: ReadonlyArray<ChatMessage>
}

export interface NestedCallFacts {
  readonly source_refs?: Schema.Json
  readonly change_evidence?: Schema.Json
}

export type ScriptFields = Readonly<Record<string, Schema.Json>>

export interface CodeModeHost {
  readonly readOnly?: boolean
  readonly call: (request: CodeModeCallRequest) => Promise<Schema.Json>
  readonly changesState: (name: string) => boolean
  readonly describe: (name: string) => Promise<Schema.Json | undefined> | Schema.Json | undefined
  readonly search?: (
    query: string,
    limit?: number
  ) => Promise<ReadonlyArray<Schema.Json>> | ReadonlyArray<Schema.Json>
  readonly list?: (
    namespace?: string
  ) => Promise<ReadonlyArray<Schema.Json>> | ReadonlyArray<Schema.Json>
  readonly sdk?: () => Promise<Schema.Json> | Schema.Json
  readonly scriptFields: (toolCallId: string, fields: () => ScriptFields) => boolean | void
  readonly concurrencyGroup?: (name: string) => string | null
}

export type ScriptAgentMode = AgentMode

export const BLOB_TRUST = { untrusted: "untrusted", user: "user" } as const
type BlobTrust = (typeof BLOB_TRUST)[keyof typeof BLOB_TRUST]

export const BLOB_FORMAT = { text: "text", json: "json" } as const
export type BlobFormat = (typeof BLOB_FORMAT)[keyof typeof BLOB_FORMAT]

export interface ScriptBlobMeta {
  readonly ref: string
  readonly source: string
  readonly bytes: number
  readonly format: BlobFormat
  readonly trust: BlobTrust
}

export interface ScriptBlob {
  readonly ref: string
  readonly source: string
  readonly text: string
  readonly format: BlobFormat
  readonly trust: BlobTrust
}

export interface CodeModeCapabilities {
  readonly readOnlyTools: boolean
  readonly allowScratch: boolean
  readonly allowDeliver: boolean
  readonly allowSpawnAgent: boolean
  readonly allowSavedScripts: boolean
  readonly allowContextEdit: boolean
  readonly allowDurableWait: boolean
  readonly allowDecisionPersistence: boolean
}

export const codeModeCapabilitiesFor = ({
  readOnly = false,
  tabOnly = false,
  callerLifecycle = false
}: {
  readonly readOnly?: boolean | undefined
  readonly tabOnly?: boolean | undefined
  readonly callerLifecycle?: boolean | undefined
}): CodeModeCapabilities => ({
  readOnlyTools: readOnly,
  allowScratch: !tabOnly,
  allowDeliver: !tabOnly,
  allowSpawnAgent: !tabOnly && !callerLifecycle,
  allowSavedScripts: !readOnly && !tabOnly,
  allowContextEdit: !readOnly && !tabOnly,
  allowDurableWait: !readOnly && !tabOnly && !callerLifecycle,
  allowDecisionPersistence: !tabOnly && !callerLifecycle
})

export const MAX_SUBCALL_INPUT_CHARS = 400_000

export const LLM_ROLE = {
  helper: "helper",
  background: "background",
  main: "main"
} as const
export type LlmRole = (typeof LLM_ROLE)[keyof typeof LLM_ROLE]

export type LlmReasoningEffort = "none" | "minimal" | "low"

export const DECISION_DOMAIN = {
  boolean: "boolean",
  choices: "choices",
  scale: "scale"
} as const

export type DecisionDomain =
  | { readonly kind: typeof DECISION_DOMAIN.boolean }
  | { readonly kind: typeof DECISION_DOMAIN.choices; readonly choices: ReadonlyArray<string> }
  | {
      readonly kind: typeof DECISION_DOMAIN.scale
      readonly min: number
      readonly max: number
    }

export interface DecisionEvidence {
  readonly label: string
  readonly text: string
}

export interface DecisionResult {
  readonly answer: boolean | string | number
  readonly confidence: number | null
}

export const validateDecisionResult = (
  domain: DecisionDomain,
  result: DecisionResult
): DecisionResult => {
  const { answer, confidence } = result
  if (
    confidence !== null &&
    (typeof confidence !== "number" ||
      !Number.isFinite(confidence) ||
      confidence < 0 ||
      confidence > 1)
  ) {
    throw new RangeError("decide returned an invalid confidence score")
  }
  switch (domain.kind) {
    case DECISION_DOMAIN.boolean:
      if (typeof answer !== "boolean") throw new TypeError("decide returned a non-boolean answer")
      return { answer, confidence }
    case DECISION_DOMAIN.choices:
      if (typeof answer !== "string" || !domain.choices.includes(answer))
        throw new RangeError("decide returned an answer outside choices")
      return { answer, confidence }
    case DECISION_DOMAIN.scale:
      if (
        typeof answer !== "number" ||
        !Number.isSafeInteger(answer) ||
        answer < domain.min ||
        answer > domain.max
      )
        throw new RangeError("decide returned an answer outside scale")
      return { answer, confidence }
  }
}

interface ScriptLlmRequest {
  readonly role: LlmRole
  readonly system: string
  readonly user: string
  readonly schema?: Readonly<Record<string, Schema.Json>> | undefined
  readonly reasoningEffort?: LlmReasoningEffort | undefined
  readonly signal: AbortSignal
}

interface ScriptDecisionHostRequest {
  readonly question: string
  readonly evidence: ReadonlyArray<DecisionEvidence>
  readonly domain: DecisionDomain
  readonly signal: AbortSignal
}

export interface ScriptContextHost {
  readonly list: (signal: AbortSignal) => Promise<Schema.Json>
  readonly pin: (
    request: {
      readonly blob: Pick<ScriptBlob, "ref" | "text">
      readonly offset: number
      readonly limit: number | undefined
      readonly label: string | undefined
    },
    signal: AbortSignal
  ) => Promise<Schema.Json>
  readonly unpin: (target: string, signal: AbortSignal) => Promise<Schema.Json>
  readonly drop: (blockId: string, signal: AbortSignal) => Promise<Schema.Json>
  readonly collapse: (
    request: {
      readonly blockIds: ReadonlyArray<string>
      readonly summary: string
    },
    signal: AbortSignal
  ) => Promise<Schema.Json>
  readonly flush: (signal: AbortSignal) => Promise<Schema.Json>
  readonly setMode: (mode: ContextVmMode, signal: AbortSignal) => Promise<Schema.Json>
}

export interface ScriptRlmHost {
  readonly context: ScriptContextHost
  readonly blobMeta: (ref: string) => Promise<ScriptBlobMeta>
  readonly blobCountLines: (source: string) => Promise<number>
  readonly blobRead: (input: {
    readonly source: string
    readonly offset: number
    readonly limit: number
  }) => Promise<{ readonly text: string; readonly truncated: boolean }>
  readonly blobLines: (input: {
    readonly source: string
    readonly fromLine: number
    readonly count: number
    readonly maxChars: number
  }) => Promise<ReadonlyArray<string>>
  readonly blobGrep: (input: {
    readonly source: string
    readonly pattern: string
    readonly limit: number
    readonly ignoreCase: boolean
    readonly maxLineChars: number
  }) => Promise<
    ReadonlyArray<{ readonly line: number; readonly text: string; readonly clipped: boolean }>
  >
  readonly deliver: (input: {
    readonly text: string
    readonly format: BlobFormat
    readonly parentToolCallId: string
  }) => Promise<{ readonly ref: string; readonly source: string; readonly bytes: number }>
  readonly llm: (request: ScriptLlmRequest) => Promise<Schema.Json>
  readonly decide: (request: ScriptDecisionHostRequest) => Promise<DecisionResult>
}

export interface ScriptAgentContextRef {
  readonly ref: string
  readonly source: string
  readonly bytes: number
  readonly lines: number
  readonly trust: BlobTrust
}

export const RequiredAgentTools = Schema.Array(Schema.NonEmptyString).check(Schema.isMaxLength(64))

export interface ScriptAgentSpecification {
  readonly prompt: string
  readonly mode: ScriptAgentMode
  readonly workingDirectory?: string
  readonly requiredTools?: ReadonlyArray<string>
  readonly model?: string
  readonly reasoningEffort?: string
  readonly label?: string
  readonly key?: string
  readonly phase?: string
  readonly schema?: Readonly<Record<string, Schema.Json>>
  readonly context?: ReadonlyArray<ScriptAgentContextRef>
}

export interface ScriptAgentRequest extends ScriptAgentSpecification {
  readonly beforeExecute?: ToolCallRequest["beforeExecute"]
  readonly parentToolCallId: string
  readonly index: number
  readonly logicalKey: string
  readonly specificationHash: string
  readonly signal: AbortSignal
}

type ScriptAgentChildReference = {
  readonly sessionRef: string
  readonly sessionId?: string
  readonly runId: string
}

type ScriptAgentChildAttemptBase = {
  readonly attempt: number
  readonly restartAttempt: number
  readonly parentRunId: string
  readonly parentToolCallId: string
}

export const CHILD_ATTEMPT = {
  queued: "queued",
  running: "running",
  succeeded: "succeeded",
  failed: "failed",
  interrupted: "interrupted",
  cancelled: "cancelled",
  invalidOutput: "invalid_output",
  launchFailed: "launch_failed"
} as const

export type ScriptAgentChildAttemptEvent =
  | (ScriptAgentChildAttemptBase & {
      readonly status: typeof CHILD_ATTEMPT.queued
    })
  | (ScriptAgentChildAttemptBase & {
      readonly status: typeof CHILD_ATTEMPT.running | typeof CHILD_ATTEMPT.succeeded
      readonly child: ScriptAgentChildReference
    })
  | (ScriptAgentChildAttemptBase & {
      readonly status:
        | typeof CHILD_ATTEMPT.failed
        | typeof CHILD_ATTEMPT.interrupted
        | typeof CHILD_ATTEMPT.cancelled
        | typeof CHILD_ATTEMPT.invalidOutput
      readonly child: ScriptAgentChildReference
      readonly error: string
      readonly retryable: boolean
    })
  | (ScriptAgentChildAttemptBase & {
      readonly status: typeof CHILD_ATTEMPT.launchFailed
      readonly error: string
      readonly retryable: boolean
    })

export interface ScriptAgentDeliverable {
  readonly ref: string
  readonly bytes: number
  readonly lines: number
  readonly title: string
  readonly preview: string
}

export const formatChildDeliverables = (
  text: string,
  deliverables: ReadonlyArray<ScriptAgentDeliverable>
): string => {
  if (deliverables.length === 0) return text
  const handles = deliverables
    .map((item) => `- ${item.title}: ${item.ref} (${item.bytes} bytes, ${item.lines} lines)`)
    .join("\n")
  return `${text}\n\n[Child deliverables]\n${handles}`
}

export interface ScriptAgentObserver {
  readonly recordReuse: (toolCallId: string) => void
  readonly reserveLaunch: () => number
  readonly recordChildAttempt: (event: ScriptAgentChildAttemptEvent) => Promise<void>
  readonly includeDeliverables?: (items: ReadonlyArray<ScriptAgentDeliverable>) => void
}

export interface ScriptAgentExecutionProfile {
  readonly hash: string
  readonly modes: Readonly<
    Record<
      ScriptAgentMode,
      {
        readonly changesState: boolean
      }
    >
  >
}

interface ScriptAgentLaunch extends ScriptAgentRequest {
  readonly launch: number
}

export interface ScriptHost {
  readonly readOnly?: boolean
  readonly executionProfile: ScriptAgentExecutionProfile
  readonly agent: (
    request: ScriptAgentLaunch,
    observer: ScriptAgentObserver
  ) => Promise<Schema.Json>
  readonly restoreChildDeliverables?: (
    child: { readonly sessionId: string; readonly runId: string },
    observer: ScriptAgentObserver
  ) => Promise<ReadonlyArray<ScriptAgentDeliverable>>
  readonly tool: CodeModeHost["call"]
  readonly changesState: CodeModeHost["changesState"]
  readonly describe?: CodeModeHost["describe"]
  readonly search?: CodeModeHost["search"]
  readonly list?: CodeModeHost["list"]
  readonly sdk?: CodeModeHost["sdk"]
  readonly concurrencyGroup?: CodeModeHost["concurrencyGroup"]
  readonly rlm?: ScriptRlmHost
}

export class ScriptShutdown extends Error {
  constructor() {
    super("Arden is stopping")
  }
}
