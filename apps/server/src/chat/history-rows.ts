import { ASSISTANT_OUTPUT_PART_TYPE } from "@arden-hq/loop"
import {
  AGENT_RESULT_ROW,
  AUTOMATION_ROW,
  COMMUNICATION_ROW,
  CONNECTION_ROW,
  CONTEXT_BLOCK,
  CONTEXT_TEXT,
  FROM_CHAT,
  GMAIL_SEND,
  INTERACTION_REFERENCE,
  MESSAGE_CLIENT,
  OUTPUT_PART,
  pageBounds,
  QUESTION_ANSWER_ROW,
  REASONING_ROW,
  RUNTIME_RUN,
  STEER_STAMP,
  TEXT_PHASE,
  TOOL_CALL_RESULT,
  TOOL_CALL_STARTED,
  TOOL_CALL_STATUS,
  TOOL_DATA,
  TOOL_DISPLAY_TITLE_ARGUMENT,
  TOOL_DURATION,
  TOOL_EXECUTION,
  TOOL_ICON,
  TOOL_NOUN,
  TOOL_PARENT,
  TOOL_PRESENTATION,
  TOOL_SOURCE,
  TOOL_TITLE,
  toolKindOf,
  toolRetry,
  UPDATE_ROW,
  type AutomationRow,
  type GmailSend,
  type HistoryAssistantMessage,
  type HistoryAssistantOutputPart,
  type HistoryContextBlock,
  type HistoryImage,
  type HistoryMessage,
  type HistoryResponse,
  type HistoryToolCall,
  type MessageReaction,
  type ReasoningRow,
  type ToolCallStatus,
  type ToolData,
  type ToolExecution,
  type ToolFace,
  type TurnWorkResponse
} from "@arden-hq/protocol/chat"
import { parseJsonTextOrUndefined } from "@arden-hq/protocol/common"
import {
  ChatHandoffSourceSchema,
  ChatImageSchema,
  ChatUpdateSchema,
  CommunicationEnvelopeSchema,
  ConnectionArrivalSchema,
  GmailSendReceiptSchema,
  QuestionAnswerSchema
} from "@arden-hq/protocol/effect/chat"
import { isActiveRunStatus } from "@arden-hq/protocol/runs"
import { actionCallView, isAgentInstruction } from "@arden-hq/protocol/views"
import { INTERACTION_KIND, INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary"
import { cutText } from "@arden-hq/std/text"
import { DateTime, Effect, Option, Predicate, Schema } from "effect"
import { contentText } from "../lib/text.js"
import { isJsonObject } from "../persistence/json.js"
import type { ChatRunRecord } from "../persistence/runs/model.js"
import type {
  AgentAssignment,
  ToolExecutionResultMetadata
} from "../persistence/tools/history-queries.js"
import {
  deliveredCallIdsOf,
  extractDeliveredTextFromArgs,
  isPrivateTextEnvelope,
  SEND_MESSAGE_TOOL_NAME
} from "../persistence/transcript/delivered-messages.js"
import { isChatEventsMessage } from "../persistence/transcript/chat-events.js"
import {
  StoredAgentResultSchema,
  StoredInteractionSenderSchema,
  interactionPreview,
  wireAgentResult,
  wireSender
} from "../persistence/transcript/interaction.js"
import {
  TRANSCRIPT_RESULT_PREVIEW_CHARS,
  type TranscriptMessageRecord,
  type TranscriptPage
} from "../persistence/transcript/model.js"
import { previewLine } from "../persistence/transcript/preview-line.js"
import {
  storedForwardedFrom,
  storedReplyQuotes,
  storedSentFrom
} from "../persistence/transcript/user-content.js"
import { ChatHistoryError } from "./history-errors.js"

type Surface = "conversation" | "work"

interface SurfaceCall {
  readonly presentation?: unknown
  readonly kind?: unknown
}

type SurfacePart =
  | { readonly type: typeof ASSISTANT_OUTPUT_PART_TYPE.text }
  | { readonly type: typeof ASSISTANT_OUTPUT_PART_TYPE.reasoning }
  | {
      readonly type: typeof ASSISTANT_OUTPUT_PART_TYPE.toolCall
      readonly tool_call_id: string
      readonly execution: "runtime" | "provider"
    }

const conversationCall = (call: SurfaceCall): boolean =>
  call.presentation === TOOL_PRESENTATION.conversation

const surfaceOfCall = (call: SurfaceCall, execution: "runtime" | "provider"): Surface =>
  execution === TOOL_EXECUTION.runtime && conversationCall(call) ? "conversation" : "work"

const surfaceOfPart = (part: SurfacePart, callsById: ReadonlyMap<string, SurfaceCall>): Surface => {
  switch (part.type) {
    case ASSISTANT_OUTPUT_PART_TYPE.text:
      return "conversation"
    case ASSISTANT_OUTPUT_PART_TYPE.reasoning:
      return "work"
    case ASSISTANT_OUTPUT_PART_TYPE.toolCall:
      return surfaceOfCall(callsById.get(part.tool_call_id) ?? {}, part.execution)
  }
}

type StoredCall = Readonly<Record<string, unknown>>

const GMAIL_SEND_TOOLS: ReadonlySet<string> = new Set([
  "email_send",
  "email_reply",
  "email_forward"
])

const decodeGmailSendReceipt = Schema.decodeUnknownOption(GmailSendReceiptSchema)

const nonEmptyText = (value: unknown): string | undefined =>
  Predicate.isString(value) && value.length > 0 ? value : undefined

const storedFace = (call: StoredCall, name: string, execution: ToolExecution): ToolFace => {
  const parent = nonEmptyText(call.parent_id)
  const title = nonEmptyText(call.display_title)
  const icon = nonEmptyText(call.icon)
  const noun = nonEmptyText(call.noun)
  const source = nonEmptyText(call.source)
  return {
    parent:
      parent === undefined
        ? { kind: TOOL_PARENT.root }
        : { kind: TOOL_PARENT.child, parent_id: parent },
    display_name: nonEmptyText(call.display_name) ?? name,
    title:
      title === undefined
        ? { kind: TOOL_TITLE.untitled }
        : { kind: TOOL_TITLE.titled, text: title },
    kind: toolKindOf(call.kind),
    icon: icon === undefined ? { kind: TOOL_ICON.plain } : { kind: TOOL_ICON.icon, name: icon },
    noun: noun === undefined ? { kind: TOOL_NOUN.unnamed } : { kind: TOOL_NOUN.noun, text: noun },
    source:
      source === undefined
        ? { kind: TOOL_SOURCE.unsourced }
        : { kind: TOOL_SOURCE.source, name: source },
    presentation:
      call.presentation === TOOL_PRESENTATION.conversation ||
      call.presentation === TOOL_PRESENTATION.status
        ? call.presentation
        : TOOL_PRESENTATION.work,
    execution
  }
}

const storedStatus = (call: StoredCall): ToolCallStatus =>
  Predicate.isBoolean(call.is_error)
    ? {
        kind: TOOL_CALL_STATUS.settled,
        is_error: call.is_error,
        retry: toolRetry(Predicate.isBoolean(call.retryable) ? call.retryable : null),
        duration: { kind: TOOL_DURATION.untimed }
      }
    : { kind: TOOL_CALL_STATUS.open }

const storedCall = (
  call: StoredCall,
  identity: { readonly id: string; readonly name: string; readonly arguments: unknown },
  execution: ToolExecution
): HistoryToolCall => ({
  id: identity.id,
  name: identity.name,
  arguments: Predicate.isString(identity.arguments)
    ? identity.arguments
    : JSON.stringify(identity.arguments ?? {}),
  ...storedFace(call, identity.name, execution),
  started: Predicate.isNumber(call.started_at)
    ? { kind: TOOL_CALL_STARTED.at, at: call.started_at }
    : { kind: TOOL_CALL_STARTED.unrecorded },
  result: Predicate.isString(call.result)
    ? { kind: TOOL_CALL_RESULT.shown, text: call.result }
    : { kind: TOOL_CALL_RESULT.unshown },
  status: storedStatus(call),
  gmail_send: { kind: GMAIL_SEND.unconfirmed },
  data:
    execution === TOOL_EXECUTION.provider &&
    Array.isArray(call.source_refs) &&
    call.source_refs.length > 0
      ? { kind: TOOL_DATA.attached, value: { source_refs: call.source_refs } }
      : { kind: TOOL_DATA.none }
})

export const historyToolCalls = (value: unknown): ReadonlyArray<HistoryToolCall> => {
  if (!Array.isArray(value)) return []
  return value.filter(Predicate.isObject).flatMap((call) => {
    const fn = Predicate.isObject(call.function) ? call.function : undefined
    const fallbackName = fn !== undefined && Predicate.isString(fn.name) ? fn.name : undefined
    const name = Predicate.isString(call.name) ? call.name : fallbackName
    if (!Predicate.isString(call.id) || name === undefined) return []
    return [
      storedCall(
        call,
        { id: call.id, name, arguments: call.arguments ?? fn?.arguments },
        TOOL_EXECUTION.runtime
      )
    ]
  })
}

export const historyProviderToolCalls = (value: unknown): ReadonlyArray<HistoryToolCall> => {
  if (!Array.isArray(value)) return []
  return value
    .filter(Predicate.isObject)
    .flatMap((call) =>
      Predicate.isString(call.id) && Predicate.isString(call.name)
        ? [
            storedCall(
              call,
              { id: call.id, name: call.name, arguments: call.arguments },
              TOOL_EXECUTION.provider
            )
          ]
        : []
    )
}

const gmailSend = (name: string, metadata: ToolExecutionResultMetadata): GmailSend => {
  if (!GMAIL_SEND_TOOLS.has(name) || metadata.isError) return { kind: GMAIL_SEND.unconfirmed }
  const receipt = decodeGmailSendReceipt(metadata.data?.["gmail_send_receipt"])
  return Option.isSome(receipt)
    ? { kind: GMAIL_SEND.confirmed, receipt: receipt.value }
    : { kind: GMAIL_SEND.unconfirmed }
}

export const withResultMetadata = (
  call: HistoryToolCall,
  metadata: ToolExecutionResultMetadata | undefined
): HistoryToolCall =>
  metadata === undefined
    ? call
    : {
        ...call,
        status: {
          kind: TOOL_CALL_STATUS.settled,
          is_error: metadata.isError,
          retry: toolRetry(metadata.retryable),
          duration:
            metadata.durationMs === undefined
              ? { kind: TOOL_DURATION.untimed }
              : { kind: TOOL_DURATION.timed, ms: metadata.durationMs }
        },
        gmail_send: gmailSend(
          actionCallView(call.name, call.id, metadata.data)?.name ?? call.name,
          metadata
        )
      }

export const withConversationResult = (
  call: HistoryToolCall,
  result: string | undefined,
  metadata: ToolExecutionResultMetadata | undefined
): HistoryToolCall => ({
  ...call,
  ...(result === undefined ? {} : { result: { kind: TOOL_CALL_RESULT.shown, text: result } }),
  ...(metadata?.data === undefined
    ? {}
    : { data: { kind: TOOL_DATA.attached, value: metadata.data } })
})

export type StampedTranscriptMessageRecord = TranscriptMessageRecord & {
  readonly envelope: TranscriptMessageRecord["envelope"] & { readonly turn_id: string }
}

const hasTurnStamp = (record: TranscriptMessageRecord): record is StampedTranscriptMessageRecord =>
  Predicate.isString(record.envelope.turn_id) && record.envelope.turn_id.length > 0

export const requireTurnStamps = Effect.fn("ChatHistory.requireTurnStamps")(function* (
  records: ReadonlyArray<TranscriptMessageRecord>,
  sessionId: string
): Effect.fn.Return<ReadonlyArray<StampedTranscriptMessageRecord>, ChatHistoryError> {
  const stamped = records.filter(hasTurnStamp)
  if (stamped.length !== records.length) {
    return yield* new ChatHistoryError({
      message: `Transcript rows for ${sessionId} are missing durable turn identity`
    })
  }
  return stamped
})

export const historyPage = (page: TranscriptPage): HistoryResponse["page"] => ({
  has_more_before: page.hasMoreBefore,
  has_more_after: page.hasMoreAfter,
  bounds: pageBounds(page.records[0]?.messageId, page.records.at(-1)?.messageId)
})

export const activeRunSnapshot = (
  run: ChatRunRecord | null,
  latestEventSequence: number,
  checkpointSequence: number,
  pendingApprovals: HistoryResponse["runtime"]["pending_approvals"],
  pendingConnections: HistoryResponse["runtime"]["pending_connections"],
  waitingToolCallIds: ReadonlyArray<string>
): HistoryResponse["runtime"]["active_run"] => {
  if (run === null || !isActiveRunStatus(run.status)) return { kind: RUNTIME_RUN.idle }
  return {
    kind: RUNTIME_RUN.active,
    run: {
      run_id: run.runId,
      turn_id: run.turnId,
      status: run.status,
      started_at: DateTime.formatIso(run.startedAt),
      updated_at: DateTime.formatIso(run.updatedAt),
      ended_at: null,
      stop_reason: null,
      checkpoint_seq: checkpointSequence,
      latest_event_seq: run.lastSequence ?? latestEventSequence,
      error_code: null,
      error_message: null,
      pending_approvals: pendingApprovals.filter((approval) => approval.run_id === run.runId),
      pending_connections: pendingConnections.filter(
        (connection) => connection.run_id === run.runId
      ),
      waiting_tool_call_ids: [...waitingToolCallIds]
    }
  }
}

export const pinnedConversationCalls = (
  records: ReadonlyArray<StampedTranscriptMessageRecord>
): ReadonlyMap<string, ReadonlyArray<string>> => {
  const pinnedByTurn = new Map<string, Array<string>>()
  for (const record of records) {
    if (record.role !== ROLE.assistant) continue
    const ids = historyToolCalls(record.envelope.tool_calls)
      .filter(conversationCall)
      .map((call) => call.id)
    if (ids.length === 0) continue
    pinnedByTurn.set(record.envelope.turn_id, [
      ...(pinnedByTurn.get(record.envelope.turn_id) ?? []),
      ...ids
    ])
  }
  return pinnedByTurn
}

export const toolResultTexts = (
  results: ReadonlyArray<TranscriptMessageRecord>
): ReadonlyMap<string, string> => {
  const texts = new Map<string, string>()
  for (const result of results) {
    const toolCallId = result.envelope.tool_call_id
    if (Predicate.isString(toolCallId)) texts.set(toolCallId, contentText(result.envelope.content))
  }
  return texts
}

export const isConversationRecord = (record: TranscriptMessageRecord): boolean =>
  record.role !== ROLE.system &&
  record.role !== ROLE.developer &&
  record.role !== ROLE.handoff &&
  typeof record.envelope.forked_from !== "string"

export const mergeTurnWorkRecords = (
  carriers: ReadonlyArray<StampedTranscriptMessageRecord>,
  results: ReadonlyArray<StampedTranscriptMessageRecord>
): ReadonlyArray<StampedTranscriptMessageRecord> => {
  const byId = new Map<string, StampedTranscriptMessageRecord>()
  for (const record of [...carriers, ...results]) byId.set(record.messageId, record)
  return [...byId.values()].sort((left, right) => left.sequence - right.sequence)
}

const compactText = (text: string): string => cutText(text, TRANSCRIPT_RESULT_PREVIEW_CHARS)

const compactArguments = (raw: string): { readonly text: string; readonly changed: boolean } => {
  const parsed = parseJsonTextOrUndefined(raw)
  if (!Predicate.isObject(parsed) || Array.isArray(parsed)) {
    return raw.length <= TRANSCRIPT_RESULT_PREVIEW_CHARS
      ? { text: raw, changed: false }
      : { text: compactText(raw), changed: true }
  }
  let changed = false
  const compact: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (Predicate.isString(value)) {
      if (key === TOOL_DISPLAY_TITLE_ARGUMENT || value.length <= TRANSCRIPT_RESULT_PREVIEW_CHARS)
        compact[key] = value
      else {
        compact[key] = compactText(value)
        changed = true
      }
    } else if (value === null || Predicate.isNumber(value) || Predicate.isBoolean(value)) {
      compact[key] = value
    } else {
      const json = JSON.stringify(value)
      if (json.length <= TRANSCRIPT_RESULT_PREVIEW_CHARS) compact[key] = value
      else changed = true
    }
  }
  return { text: changed ? JSON.stringify(compact) : raw, changed }
}

export const compactTurnWork = (response: TurnWorkResponse): TurnWorkResponse => ({
  ...response,
  messages: response.messages.map((message) => {
    if (message.role === ROLE.tool) {
      const content = compactText(message.content)
      return content === message.content ? message : { ...message, content, compact: true }
    }
    if (message.role !== ROLE.assistant) return message
    let changed = false
    const toolCalls = message.tool_calls.map((call) => {
      const compacted = compactArguments(call.arguments)
      const result =
        call.result.kind === TOOL_CALL_RESULT.shown
          ? { ...call.result, text: compactText(call.result.text) }
          : call.result
      if (!compacted.changed && result === call.result) return call
      changed = true
      return { ...call, arguments: compacted.text, result }
    })
    return changed ? { ...message, tool_calls: toolCalls, compact: true } : message
  })
})

export interface MessageSources {
  readonly pinnedResults: ReadonlyMap<string, string>
  readonly parentSource: ChatHandoffSource | undefined
  readonly assignment: AgentAssignment | undefined
  readonly reactions: ReadonlyMap<string, ReadonlyArray<MessageReaction>>
}

export const workSources = (parentSource: ChatHandoffSource | undefined): MessageSources => ({
  pinnedResults: new Map(),
  parentSource,
  assignment: undefined,
  reactions: new Map()
})

export const projectMessages = Effect.fn("ChatHistory.projectMessages")(function* (
  records: ReadonlyArray<StampedTranscriptMessageRecord>,
  resultMetadata: ReadonlyMap<string, ToolExecutionResultMetadata>,
  surface: Surface,
  options: MessageSources
): Effect.fn.Return<ReadonlyArray<HistoryMessage>, never> {
  const messages: Array<HistoryMessage> = []
  for (const record of records) {
    const projected = projectMessage(
      record,
      resultMetadata,
      surface,
      options.pinnedResults,
      options.parentSource,
      options.assignment,
      options.reactions.get(record.messageId) ?? []
    )
    if (projected === null) continue
    for (const warning of projected.warnings) {
      yield* Effect.logWarning(warning, {
        sessionId: record.sessionId,
        messageId: record.messageId,
        surface
      })
    }
    messages.push(projected.message)
  }
  return messages
})

const storedToolCallIds = (value: unknown): string[] =>
  Array.isArray(value)
    ? value
        .filter(Predicate.isObject)
        .flatMap((call) => (Predicate.isString(call.id) ? [call.id] : []))
    : []

export const historyToolCallIds = (records: ReadonlyArray<TranscriptMessageRecord>): string[] => [
  ...new Set(
    records.flatMap((record) => [
      ...storedToolCallIds(record.envelope.provider_tool_calls),
      ...storedToolCallIds(record.envelope.tool_calls),
      ...(record.role === ROLE.tool && Predicate.isString(record.envelope.tool_call_id)
        ? [record.envelope.tool_call_id]
        : [])
    ])
  )
]

interface ProjectedMessage {
  readonly message: HistoryMessage
  readonly warnings: ReadonlyArray<string>
}

export type ChatHandoffSource = typeof ChatHandoffSourceSchema.Type

const decoded = <A>(schema: Schema.Codec<A, unknown>, value: unknown): A | undefined =>
  Option.getOrUndefined(Schema.decodeUnknownOption(schema)(value))

const AutomationSchema = Schema.Struct({
  task_id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  prompt: Schema.NonEmptyString,
  context_mode: Schema.Literals(["fresh", "continue", "fork"] as const)
})

const automationRow = (value: unknown): AutomationRow => {
  const automation = decoded(AutomationSchema, value)
  return automation === undefined
    ? { kind: AUTOMATION_ROW.none }
    : { kind: AUTOMATION_ROW.automation, ...automation }
}

const toolStatus = (
  envelope: Readonly<Record<string, unknown>>,
  metadata: ToolExecutionResultMetadata | undefined
): ToolCallStatus => {
  if (metadata !== undefined)
    return {
      kind: TOOL_CALL_STATUS.settled,
      is_error: metadata.isError,
      retry: toolRetry(metadata.retryable),
      duration: { kind: TOOL_DURATION.untimed }
    }
  if (!Predicate.isBoolean(envelope.is_error)) return { kind: TOOL_CALL_STATUS.open }
  return {
    kind: TOOL_CALL_STATUS.settled,
    is_error: envelope.is_error,
    retry: toolRetry(Predicate.isBoolean(envelope.retryable) ? envelope.retryable : null),
    duration: { kind: TOOL_DURATION.untimed }
  }
}

const storedRowData = (value: unknown): ToolData =>
  isJsonObject(value) ? { kind: TOOL_DATA.attached, value } : { kind: TOOL_DATA.none }

export const projectMessage = (
  record: StampedTranscriptMessageRecord,
  resultMetadata: ReadonlyMap<string, ToolExecutionResultMetadata>,
  surface: Surface,
  pinnedResults: ReadonlyMap<string, string>,
  parentSource: ChatHandoffSource | undefined,
  assignment: AgentAssignment | undefined,
  reactions: ReadonlyArray<MessageReaction> = []
): ProjectedMessage | null => {
  if (record.role === ROLE.system || record.role === ROLE.developer || record.role === ROLE.handoff)
    return null
  if (typeof record.envelope.forked_from === "string") return null
  if (isChatEventsMessage(record.envelope)) return null
  const envelope: Readonly<Record<string, unknown>> = record.envelope
  const contentValue = envelope.content
  const storedContent = contentText(contentValue)
  const conversation = surface === "conversation"
  const base = {
    message_id: record.messageId,
    turn_id: record.envelope.turn_id,
    content: conversation || record.role === ROLE.tool ? storedContent : "",
    seq: record.sequence,
    created_at: DateTime.formatIso(record.createdAt),
    client:
      record.clientId === null
        ? { kind: MESSAGE_CLIENT.untracked }
        : { kind: MESSAGE_CLIENT.tracked, client_id: record.clientId },
    applied:
      typeof envelope.applied_at === "string"
        ? { kind: STEER_STAMP.stamped, at: envelope.applied_at }
        : { kind: STEER_STAMP.unstamped },
    context: conversation ? contentContext(contentValue) : [],
    reply_to: storedReplyQuotes(envelope.replyTo),
    compact: envelope.compact === true
  } as const
  if (record.role === ROLE.assistant) {
    const assistant = projectAssistant(envelope, surface, resultMetadata, pinnedResults)
    return {
      message: {
        ...base,
        role: ROLE.assistant,
        content: assistant.content,
        tool_calls: assistant.tool_calls,
        output_parts: assistant.output_parts,
        reasoning: assistant.reasoning,
        automation: conversation
          ? automationRow(envelope.automation)
          : { kind: AUTOMATION_ROW.none },
        reactions,
        single_bubble: isPrivateTextEnvelope(envelope) && conversation
      },
      warnings: assistant.warnings
    }
  }
  if (record.role === ROLE.tool) {
    const toolCallId = Predicate.isString(envelope.tool_call_id) ? envelope.tool_call_id : ""
    const metadata = resultMetadata.get(toolCallId)
    return {
      message: {
        ...base,
        role: ROLE.tool,
        tool_call_id: toolCallId,
        status: toolStatus(envelope, metadata),
        data:
          metadata?.data === undefined
            ? storedRowData(envelope.data)
            : { kind: TOOL_DATA.attached, value: metadata.data }
      },
      warnings: []
    }
  }
  if (record.role === ROLE.user) {
    const questionAnswer = decoded(QuestionAnswerSchema, envelope.question_answer)
    return {
      message: {
        ...base,
        role: ROLE.user,
        images: contentImages(contentValue),
        question_answer:
          questionAnswer === undefined
            ? { kind: QUESTION_ANSWER_ROW.none }
            : { kind: QUESTION_ANSWER_ROW.answer, question_id: questionAnswer.question_id },
        sent_from: storedSentFrom(envelope.sent_from),
        forwarded_from: storedForwardedFrom(envelope.forwarded_from),
        reactions
      },
      warnings: []
    }
  }
  return projectInteraction(envelope, base, surface, parentSource, assignment)
}

type RowBase = Pick<
  HistoryAssistantMessage,
  | "message_id"
  | "turn_id"
  | "content"
  | "seq"
  | "created_at"
  | "client"
  | "applied"
  | "context"
  | "reply_to"
  | "compact"
>

const projectInteraction = (
  envelope: Readonly<Record<string, unknown>>,
  base: RowBase,
  surface: Surface,
  parentSource: ChatHandoffSource | undefined,
  assignment: AgentAssignment | undefined
): ProjectedMessage | null => {
  const conversation = surface === "conversation"
  const decodedSender = decoded(StoredInteractionSenderSchema, envelope)
  const assignmentTask =
    decodedSender?.kind === INTERACTION_KIND.assignment &&
    decodedSender.from.source === INTERACTION_SOURCE.agent &&
    decodedSender.to !== undefined &&
    decodedSender.from.id === assignment?.fromSessionRef &&
    decodedSender.to.id === assignment?.toSessionRef &&
    decodedSender.caused_by?.type === INTERACTION_REFERENCE.toolCall &&
    decodedSender.caused_by.id === assignment?.toolCallId
      ? assignment?.task
      : undefined
  if (
    conversation &&
    decodedSender?.kind === INTERACTION_KIND.assignment &&
    decodedSender.from.source === INTERACTION_SOURCE.agent &&
    decodedSender.to !== undefined &&
    assignmentTask === undefined
  )
    return null
  if (decodedSender === undefined) return null
  const sender = wireSender(decodedSender)
  const result = decoded(StoredAgentResultSchema, envelope.agent_result)
  const communication = conversation
    ? decoded(CommunicationEnvelopeSchema, envelope.communication)
    : undefined
  const update = decoded(ChatUpdateSchema, envelope.update)
  const connection = decoded(ConnectionArrivalSchema, envelope.connection)
  const fromChat =
    decoded(ChatHandoffSourceSchema, envelope.from_chat) ??
    (isAgentInstruction(sender, parentSource?.session_ref) ? parentSource : undefined)
  return {
    message: {
      ...base,
      ...sender,
      role: ROLE.interaction,
      content: assignmentTask ?? base.content,
      forwarded_from: storedForwardedFrom(envelope.forwarded_from),
      from_chat:
        fromChat === undefined
          ? { kind: FROM_CHAT.direct }
          : { kind: FROM_CHAT.handedOver, ...fromChat },
      connection:
        connection === undefined
          ? { kind: CONNECTION_ROW.none }
          : { kind: CONNECTION_ROW.answered, arrival: connection },
      communication:
        communication === undefined
          ? { kind: COMMUNICATION_ROW.none }
          : { kind: COMMUNICATION_ROW.letter, envelope: communication },
      update:
        update === undefined ? { kind: UPDATE_ROW.none } : { kind: UPDATE_ROW.update, update },
      agent_result:
        result === undefined
          ? { kind: AGENT_RESULT_ROW.none }
          : {
              kind: AGENT_RESULT_ROW.report,
              result: {
                ...wireAgentResult(result),
                preview: interactionPreview(previewLine(result.content) ?? result.preview)
              }
            },
      automation: conversation ? automationRow(envelope.automation) : { kind: AUTOMATION_ROW.none }
    },
    warnings:
      conversation && envelope.communication !== undefined && communication === undefined
        ? ["communication envelope is invalid; dropped"]
        : []
  }
}

const conversationPartsAfterReconciliation = (
  surface: Surface,
  parts: ReadonlyArray<HistoryAssistantOutputPart>,
  textReconciled: boolean,
  storedContent: string
): ReadonlyArray<HistoryAssistantOutputPart> => {
  if (surface === "work" || textReconciled) return parts
  if (storedContent.length === 0) return parts.filter((part) => part.type !== OUTPUT_PART.text)
  return []
}

interface AssistantSurfaceProjection {
  readonly content: string
  readonly tool_calls: ReadonlyArray<HistoryToolCall>
  readonly reasoning: ReasoningRow
  readonly output_parts: ReadonlyArray<HistoryAssistantOutputPart>
  readonly warnings: ReadonlyArray<string>
}

const projectAssistant = (
  envelope: Readonly<Record<string, unknown>>,
  surface: Surface,
  resultMetadata: ReadonlyMap<string, ToolExecutionResultMetadata>,
  pinnedResults: ReadonlyMap<string, string>
): AssistantSurfaceProjection => {
  const storedContent = contentText(envelope.content)
  const runtimeCalls = historyToolCalls(envelope.tool_calls).map((call) =>
    withResultMetadata(call, resultMetadata.get(call.id))
  )
  const providerCalls = historyProviderToolCalls(envelope.provider_tool_calls)
  const callsById = new Map(runtimeCalls.map((call) => [call.id, call]))
  const providerIds = new Set(providerCalls.map((call) => call.id))
  const warnings: Array<string> = []

  const decodedParts = Array.isArray(envelope.output_parts)
    ? envelope.output_parts.flatMap(
        (part, sourceIndex): ReadonlyArray<HistoryAssistantOutputPart> => {
          if (!Predicate.isObject(part)) return []
          if (
            part.type === OUTPUT_PART.text &&
            Predicate.isString(part.text) &&
            part.text.length > 0
          ) {
            const phase =
              part.phase === TEXT_PHASE.commentary || part.phase === TEXT_PHASE.finalAnswer
                ? part.phase
                : TEXT_PHASE.unmarked
            return [{ type: "text", text: part.text, phase, source_index: sourceIndex }]
          }
          if (
            part.type === OUTPUT_PART.reasoning &&
            Predicate.isString(part.text) &&
            part.text.length > 0
          ) {
            return [{ type: "reasoning", text: part.text, source_index: sourceIndex }]
          }
          if (
            part.type === OUTPUT_PART.toolCall &&
            Predicate.isString(part.tool_call_id) &&
            (part.execution === TOOL_EXECUTION.runtime ||
              part.execution === TOOL_EXECUTION.provider)
          ) {
            const known =
              part.execution === TOOL_EXECUTION.runtime
                ? callsById.has(part.tool_call_id)
                : providerIds.has(part.tool_call_id)
            if (!known) {
              warnings.push(
                `output_parts[${sourceIndex}] names unknown ${part.execution} tool call ${part.tool_call_id}; dropped`
              )
              return []
            }
            return [
              {
                type: "tool_call",
                tool_call_id: part.tool_call_id,
                execution: part.execution,
                source_index: sourceIndex
              }
            ]
          }
          return []
        }
      )
    : undefined

  const privateText = isPrivateTextEnvelope(envelope)
  const deliveredByCallId = new Map<string, string>()
  if (privateText) {
    const deliveredIds = deliveredCallIdsOf(envelope)
    for (const call of runtimeCalls) {
      if (call.name !== SEND_MESSAGE_TOOL_NAME) continue
      const meta = resultMetadata.get(call.id)
      const durablyDelivered =
        meta !== undefined &&
        !meta.isError &&
        typeof meta.data?.["delivered_text"] === "string" &&
        meta.data["delivered_text"].length > 0
          ? meta.data["delivered_text"]
          : undefined
      if (durablyDelivered !== undefined) {
        deliveredByCallId.set(call.id, durablyDelivered)
        continue
      }
      if (!deliveredIds.has(call.id)) continue
      const text = extractDeliveredTextFromArgs(call.arguments)
      if (text !== undefined) deliveredByCallId.set(call.id, text)
    }
  }

  const textJoin =
    decodedParts === undefined
      ? storedContent
      : decodedParts.flatMap((part) => (part.type === OUTPUT_PART.text ? [part.text] : [])).join("")
  const textReconciled = textJoin === storedContent
  if (!privateText && decodedParts !== undefined && !textReconciled) {
    warnings.push(
      `output_parts text (${textJoin.length} chars) does not cover content (${storedContent.length} chars); text parts dropped`
    )
  }
  const privateConversationParts = (): ReadonlyArray<HistoryAssistantOutputPart> => {
    if (decodedParts === undefined) {
      return [...deliveredByCallId.values()].map((text, index) => ({
        type: "text" as const,
        text,
        phase: TEXT_PHASE.unmarked,
        source_index: index
      }))
    }
    return decodedParts.flatMap((part): ReadonlyArray<HistoryAssistantOutputPart> => {
      if (part.type !== OUTPUT_PART.toolCall) return []
      const delivered =
        part.execution === TOOL_EXECUTION.runtime
          ? deliveredByCallId.get(part.tool_call_id)
          : undefined
      if (delivered !== undefined) {
        return [
          {
            type: "text",
            text: delivered,
            phase: TEXT_PHASE.unmarked,
            source_index: part.source_index
          }
        ]
      }
      return surfaceOfPart(part, callsById) === "conversation" ? [part] : []
    })
  }
  const outputParts: ReadonlyArray<HistoryAssistantOutputPart> =
    privateText && surface === "conversation"
      ? privateConversationParts()
      : conversationPartsAfterReconciliation(
          surface,
          (decodedParts ?? []).filter((part) => surfaceOfPart(part, callsById) === surface),
          textReconciled,
          storedContent
        )
  const toolCalls = [...providerCalls, ...runtimeCalls]
    .filter((call) => surfaceOfCall(call, call.execution) === surface)
    .map((call) =>
      surface === "work"
        ? call
        : withConversationResult(call, pinnedResults.get(call.id), resultMetadata.get(call.id))
    )
  const reasoning =
    Predicate.isString(envelope.reasoning_content) && envelope.reasoning_content.length > 0
      ? envelope.reasoning_content
      : undefined
  const conversationContent = privateText
    ? [...deliveredByCallId.values()].join("\n\n")
    : storedContent
  return {
    content: surface === "conversation" ? conversationContent : "",
    tool_calls: toolCalls,
    reasoning:
      surface === "work" && reasoning !== undefined
        ? { kind: REASONING_ROW.reasoned, text: reasoning }
        : { kind: REASONING_ROW.none },
    output_parts: outputParts,
    warnings
  }
}

const decodeHistoryImage = Schema.decodeUnknownOption(ChatImageSchema)

const contentImages = (value: unknown): ReadonlyArray<HistoryImage> => {
  if (!Array.isArray(value)) return []
  return value.flatMap((block) => {
    const decodedImage = decodeHistoryImage(block)
    return Option.isSome(decodedImage) ? [decodedImage.value] : []
  })
}

const contentContext = (value: unknown): ReadonlyArray<HistoryContextBlock> => {
  if (!Array.isArray(value)) return []
  return value.filter(Predicate.isObject).flatMap((block) => {
    if (block.type !== CONTEXT_BLOCK || !Predicate.isString(block.content_type)) return []
    const metadata = Predicate.isObject(block.metadata)
      ? Object.fromEntries(
          Object.entries(block.metadata).filter((entry): entry is [string, string] =>
            Predicate.isString(entry[1])
          )
        )
      : {}
    return [
      {
        type: "context" as const,
        content_type: block.content_type,
        content: Predicate.isString(block.content)
          ? { kind: CONTEXT_TEXT.text, text: block.content }
          : { kind: CONTEXT_TEXT.empty },
        metadata
      }
    ]
  })
}
