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
  readonly scriptFields: (toolCallId: string, fields: () => ScriptFields) => void
  readonly concurrencyGroup?: (name: string) => string | null
}

export type ScriptAgentMode = AgentMode

export const BLOB_TRUST = { untrusted: "untrusted" } as const
type BlobTrust = (typeof BLOB_TRUST)[keyof typeof BLOB_TRUST]

export const BLOB_FORMAT = { text: "text", json: "json" } as const
export type BlobFormat = (typeof BLOB_FORMAT)[keyof typeof BLOB_FORMAT]

export interface ScriptBlob {
  readonly ref: string
  readonly source: string
  readonly text: string
  readonly format: BlobFormat
  readonly trust: BlobTrust
}

export const DECIDER_ROLE = { helper: "helper", background: "background" } as const
export type DeciderRole = (typeof DECIDER_ROLE)[keyof typeof DECIDER_ROLE]

export interface ScriptDecisionRequest {
  readonly role: DeciderRole
  readonly system: string
  readonly user: string
  readonly schema: Readonly<Record<string, Schema.Json>>
  readonly signal: AbortSignal
}

export interface ScriptContextHost {
  readonly list: (signal: AbortSignal) => Promise<Schema.Json>
  readonly pin: (
    request: {
      readonly blob: ScriptBlob
      readonly offset: number
      readonly limit: number | undefined
      readonly label: string | undefined
    },
    signal: AbortSignal
  ) => Promise<Schema.Json>
  readonly unpin: (target: string, signal: AbortSignal) => Promise<Schema.Json>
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
  readonly blob: (ref: string) => Promise<ScriptBlob>
  readonly deliver: (input: {
    readonly text: string
    readonly format: BlobFormat
    readonly parentToolCallId: string
  }) => Promise<{ readonly ref: string; readonly source: string; readonly bytes: number }>
  readonly decide: (request: ScriptDecisionRequest) => Promise<Schema.Json>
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

export interface ScriptAgentObserver {
  readonly recordReuse: (toolCallId: string) => void
  readonly reserveLaunch: () => number
  readonly recordChildAttempt: (event: ScriptAgentChildAttemptEvent) => Promise<void>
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
