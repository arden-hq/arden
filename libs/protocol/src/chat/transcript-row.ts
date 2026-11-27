import type { ROLE } from "@arden-hq/std/message-vocabulary"
import type { AppSettingsTabId } from "../common/navigation.js"
import type { TodoStatus } from "../common/schema.js"
import type { ComputerStep } from "../computer/schema.js"
import type { ScriptAgent, ScriptAgentAttempt } from "../workflows/schema.js"
import type { WorkflowStatus } from "../workflows/status.js"
import type { CapabilityProposal } from "./capability-proposal.js"
import type { ChangeEvidence } from "./change-evidence.js"
import type { AgentMode } from "./child-agent.js"
import type { ChatUpdate, CommunicationEnvelope } from "./communication-schema.js"
import type { GmailSendReceipt } from "./gmail-receipt.js"
import type { ChatSentFrom, ConnectionArrival, OutputTextPhase } from "./history-message-schema.js"
import type { TurnToolCallCount } from "./history-page-schema.js"
import type { AgentResult, InteractionSender } from "./interaction.js"
import type { RuntimeRunStatus } from "./runtime.js"

export const TRANSCRIPT_ROLE = {
  user: "user",
  automation: "automation",
  assistant: "assistant",
  reasoning: "reasoning",
  activity: "activity",
  todo: "todo",
  status: "status",
  error: "error"
} as const

export type TranscriptRole = (typeof TRANSCRIPT_ROLE)[keyof typeof TRANSCRIPT_ROLE]
export type TranscriptWorkAuthority =
  | { readonly known: false }
  | { readonly known: true; readonly before: string | null }
export type TranscriptTurnMeta = {
  readonly startedAt: number
  readonly endedAt: number | null
  readonly durationMs: number | null
  readonly hasWork: boolean
  readonly hasToolWork: boolean
  readonly toolCalls: ReadonlyArray<TurnToolCallCount>
  readonly workBefore: TranscriptWorkAuthority
}
export type TranscriptUiImage = {
  readonly mediaType: "image/png" | "image/jpeg"
  readonly data: string
}
export type TranscriptReplyContext = {
  readonly messageId: string
  readonly role: typeof ROLE.user | typeof ROLE.assistant
  readonly content: string
}
export type TranscriptSource = {
  readonly turnId: string | null
  readonly sourceIndex: number | null
  readonly sourcePartIndex: number | null
  readonly sourceMessageId: string | null
  readonly suppressEntryMotion: boolean
}
export type TranscriptTodoList = {
  readonly items: ReadonlyArray<{ readonly content: string; readonly status: TodoStatus }>
  readonly explanation: string | null
}
export type TranscriptChildAgentRef = {
  readonly sessionRef: string
  readonly mode: AgentMode
  readonly childRunId: string
  readonly childSessionId: string
  readonly status: string
}
export type TranscriptSourceRef = {
  readonly provider: string
  readonly kind: string
  readonly ref: string
  readonly title: string
}
export type TranscriptHistoryAddress = {
  readonly sessionId: string
  readonly turnId: string
  readonly toolCallId: string
}
export type TranscriptApprovalEdit = {
  readonly field: string
  readonly label: string
  readonly from: string
  readonly to: string
}
export type TranscriptToolApprovalFact =
  | {
      readonly by: "user"
      readonly decision: "approved" | "rejected"
      readonly feedback: string | null
      readonly edits: ReadonlyArray<TranscriptApprovalEdit>
    }
  | { readonly by: "mode" | "helper"; readonly decision: "approved" | "rejected" }
export type TranscriptMailSendProof = {
  readonly receipt: GmailSendReceipt
  readonly accountRef: string | null
}
export type TranscriptMailDraftSaved = { readonly account: string }
export type TranscriptAutomationCreated = {
  readonly automationRef: string
  readonly name: string
  readonly nextRunAt: string | null
}
export type TranscriptCardPayment = {
  readonly card: string
  readonly amount: string
  readonly shop: string
}
export type TranscriptChatSent = { readonly sessionRef: string; readonly name: string }
export type TranscriptDestinationRef =
  | { readonly kind: "home" }
  | { readonly kind: "space"; readonly space_id: string }
  | { readonly kind: "automation"; readonly automation_ref: string | null }
  | { readonly kind: "task"; readonly item_id: string }
  | { readonly kind: "task_file"; readonly item_id: string; readonly attachment_id: number }
  | { readonly kind: "session"; readonly session_ref: string; readonly turn_id: string | null }
  | { readonly kind: "memory"; readonly path: string | null }
  | { readonly kind: "settings"; readonly tab: AppSettingsTabId | null }
export type TranscriptNavigationRequest = {
  readonly destination: TranscriptDestinationRef
  readonly label: string
}
export type TranscriptCodeModeTraceTool = {
  readonly toolCallId: string
  readonly name: string
  readonly status: "running" | "completed" | "failed"
  readonly changesState: boolean
  readonly args: Readonly<Record<string, unknown>>
  readonly preview: string | null
  readonly changeEvidence: ChangeEvidence | null
}
export type TranscriptCodeModeTraceAgent = {
  readonly key: string | null
  readonly sessionRef: string | null
  readonly runId: string | null
  readonly reusedToolCallId: string | null
  readonly attempts: ReadonlyArray<ScriptAgentAttempt>
  readonly executionStatus: RuntimeRunStatus | "invalid_output" | "unavailable" | null
  readonly index: number
  readonly label: string
  readonly mode: NonNullable<ScriptAgent["mode"]>
  readonly status: "running" | "completed" | "failed"
}
export type TranscriptDetachedScript = {
  readonly workflowRef: string
  readonly version: number
  readonly attempt: number
  readonly status: WorkflowStatus
}
export type TranscriptCodeModeTrace = {
  readonly phases: ReadonlyArray<string>
  readonly tools: ReadonlyArray<TranscriptCodeModeTraceTool>
  readonly agents: ReadonlyArray<TranscriptCodeModeTraceAgent>
  readonly detached: TranscriptDetachedScript | null
}

export type TranscriptActivityItemStatus = "ongoing" | "executed"
export type TranscriptActivityItemPresentation = "work" | "conversation" | "status"
export type TranscriptActivityItemTaskStatus =
  | "running"
  | "failed"
  | "cancelled"
  | "interrupted"
  | "completed"
export type TranscriptActivityLabel = "Calling" | "Called" | "Stopped"

type TranscriptActivityItemBase = {
  readonly id: string
  readonly presentation: TranscriptActivityItemPresentation | null
  readonly toolCallId: string | null
  readonly toolExecution: "runtime" | "provider" | null
  readonly kind: string
  readonly displayName: string | null
  readonly displayTitle: string | null
  readonly icon: string | null
  readonly noun: string | null
  readonly source: string | null
  readonly target: string
  readonly args: string | null
  readonly result: string | null
  readonly preview: string | null
  readonly compact: boolean | null
  readonly historyAddress: TranscriptHistoryAddress | null
  readonly liveOutput: string | null
  readonly liveOutputTruncated: boolean | null
  readonly status: TranscriptActivityItemStatus
  readonly waiting: boolean | null
  readonly startedAt: number | null
  readonly runId: string | null
  readonly parentToolId: string | null
  readonly error: boolean | null
  readonly retryable: boolean | null
  readonly durationMs: number | null
  readonly sourceRefs: ReadonlyArray<TranscriptSourceRef>
  readonly capabilityProposal: CapabilityProposal | null
  readonly navigationRequest: TranscriptNavigationRequest | null
  readonly chatSent: TranscriptChatSent | null
  readonly changeEvidence: ChangeEvidence | null
  readonly approval: TranscriptToolApprovalFact | null
  readonly mailSent: TranscriptMailSendProof | null
  readonly mailDraft: TranscriptMailDraftSaved | null
  readonly computerStep: ComputerStep | null
  readonly automationCreated: TranscriptAutomationCreated | null
  readonly cardPayment: TranscriptCardPayment | null
  readonly codeModeCalls: ReadonlyArray<string> | null
  readonly codeModeTrace: TranscriptCodeModeTrace | null
}

export type TranscriptToolCallItem = TranscriptActivityItemBase & { readonly semanticKind: null }
export type TranscriptAgentCallItem = TranscriptActivityItemBase & {
  readonly semanticKind: "agent"
  readonly childAgent: TranscriptChildAgentRef | null
  readonly taskStatus: TranscriptActivityItemTaskStatus | null
}
export type TranscriptScriptCallItem = TranscriptActivityItemBase & {
  readonly semanticKind: "code"
}
export type TranscriptActivityItem =
  | TranscriptToolCallItem
  | TranscriptAgentCallItem
  | TranscriptScriptCallItem
export type TranscriptActivityState = {
  readonly items: ReadonlyArray<TranscriptActivityItem>
  readonly label: TranscriptActivityLabel
  readonly done: boolean
}

type TranscriptRowBase = TranscriptSource & {
  readonly id: string
  readonly content: string
  readonly turn: TranscriptTurnMeta | null
}
type TranscriptPromptFields = {
  readonly replyTo: ReadonlyArray<TranscriptReplyContext> | null
  readonly sentFrom: ChatSentFrom | null
  readonly images: ReadonlyArray<TranscriptUiImage>
  readonly sender: InteractionSender | null
  readonly startsTurn: boolean
}
export type TranscriptUserRow = TranscriptRowBase &
  TranscriptPromptFields & {
    readonly role: typeof TRANSCRIPT_ROLE.user
    readonly agentResult: AgentResult | null
    readonly communication: CommunicationEnvelope | null
    readonly update: ChatUpdate | null
    readonly questionAnswerId: string | null
    readonly continuesWork: boolean
    readonly connection: ConnectionArrival | null
    readonly fromChat: { readonly sessionId: string; readonly sessionRef: string } | null
    readonly forwardedFrom: {
      readonly sessionId: string
      readonly sessionRef: string
      readonly messageId: string
    } | null
    readonly turnShell: boolean
  }
export type TranscriptAutomationRow = TranscriptRowBase &
  TranscriptPromptFields & {
    readonly role: typeof TRANSCRIPT_ROLE.automation
    readonly automation: {
      readonly taskId: string
      readonly name: string
      readonly prompt: string
      readonly contextMode: "fresh" | "continue" | "fork"
    }
  }
export type TranscriptAssistantRow = TranscriptRowBase & {
  readonly role: typeof TRANSCRIPT_ROLE.assistant
  readonly replyTo: ReadonlyArray<TranscriptReplyContext> | null
  readonly assistantPhase: Exclude<OutputTextPhase, "unmarked"> | null
  readonly replacesAnswer: boolean
  readonly beingFixed: boolean
}
export type TranscriptReasoningRow = TranscriptRowBase & {
  readonly role: typeof TRANSCRIPT_ROLE.reasoning
}
export type TranscriptActivityRow = TranscriptRowBase & {
  readonly role: typeof TRANSCRIPT_ROLE.activity
  readonly activity: TranscriptActivityState
}
export type TranscriptTodoRow = TranscriptRowBase & {
  readonly role: typeof TRANSCRIPT_ROLE.todo
  readonly todo: TranscriptTodoList
}
export type TranscriptStatusRow = TranscriptRowBase & {
  readonly role: typeof TRANSCRIPT_ROLE.status
}
export type TranscriptErrorRow = TranscriptRowBase & {
  readonly role: typeof TRANSCRIPT_ROLE.error
  readonly detail: string | null
}
export type TranscriptRow =
  | TranscriptUserRow
  | TranscriptAutomationRow
  | TranscriptAssistantRow
  | TranscriptReasoningRow
  | TranscriptActivityRow
  | TranscriptTodoRow
  | TranscriptStatusRow
  | TranscriptErrorRow

export type CanonicalTranscript = {
  readonly rows: ReadonlyArray<TranscriptRow>
  readonly active_activity_id: string | null
}
export const CANONICAL_TURN_WORK = { none: "none", projected: "projected" } as const
export type CanonicalTurnWork =
  | { readonly kind: typeof CANONICAL_TURN_WORK.none }
  | {
      readonly kind: typeof CANONICAL_TURN_WORK.projected
      readonly rows: ReadonlyArray<TranscriptRow>
    }
