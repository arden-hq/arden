import { ANSWER_UI_FENCE } from "@arden-hq/answer-ui/fence"
import { AGENT_EVENT_TAG, ASSISTANT_TEXT_PHASE, StopReason, type AgentEvent } from "@arden-hq/loop"
import type { ChatProjectionEvent } from "@arden-hq/protocol"
import {
  GMAIL_SEND,
  STREAM_RECORD,
  TOOL_DATA,
  TOOL_EXECUTION,
  TOOL_ICON,
  TOOL_NOUN,
  TOOL_PARENT,
  TOOL_PRESENTATION,
  TOOL_SOURCE,
  TOOL_TITLE,
  chatDecoders,
  isEphemeralChatEvent,
  messageEnd,
  toolKindOf,
  toolRetry,
  type GmailSend,
  type ToolData,
  type ToolExecution,
  type ToolFace,
  type ToolPresentation
} from "@arden-hq/protocol/chat"
import { isRecord } from "@arden-hq/std/json"
import { actionCallView } from "@arden-hq/protocol/views"
import { projectActionData, RUN_ACTION_TOOL } from "../persistence/tools/tool-roles.js"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import {
  deliveredCallIdsForAssistantAt,
  deliveredCallIdsOf,
  deliveredSendMessageCalls,
  extractDeliveredTextFromArgs,
  SEND_MESSAGE_TOOL_NAME
} from "../persistence/transcript/delivered-messages.js"
import { makeTextBubbleBuffer } from "./text-bubbles.js"

type ToolInputStarted = Extract<AgentEvent, { readonly _tag: "ToolInputStarted" }>
type ToolInputDelta = Extract<AgentEvent, { readonly _tag: "ToolInputDelta" }>
type ToolInputEnded = Extract<AgentEvent, { readonly _tag: "ToolInputEnded" }>
type ToolStarted = Extract<AgentEvent, { readonly _tag: "ToolStarted" }>
type ToolCompleted = Extract<AgentEvent, { readonly _tag: "ToolCompleted" }>
type ToolEvent<Type extends ChatProjectionEvent["type"]> = Extract<
  ChatProjectionEvent,
  { readonly type: Type }
>

export type ChatEventBatch = ReadonlyArray<ChatProjectionEvent>

const GMAIL_SEND_TOOLS: ReadonlySet<string> = new Set([
  "email_send",
  "email_reply",
  "email_forward"
])

const stringField = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined

const presentationOf = (value: unknown): ToolPresentation =>
  value === TOOL_PRESENTATION.conversation || value === TOOL_PRESENTATION.status
    ? value
    : TOOL_PRESENTATION.work

const toolData = (value: unknown): ToolData =>
  isRecord(value) ? { kind: TOOL_DATA.attached, value } : { kind: TOOL_DATA.none }

const gmailSend = (data: unknown): GmailSend => {
  if (!isRecord(data)) return { kind: GMAIL_SEND.unconfirmed }
  try {
    const receipt = chatDecoders.gmailSendReceipt(data["gmail_send_receipt"])
    return { kind: GMAIL_SEND.confirmed, receipt }
  } catch {
    return { kind: GMAIL_SEND.unconfirmed }
  }
}

const executionOf = (event: ToolStarted | ToolCompleted): ToolExecution =>
  event.execution ?? TOOL_EXECUTION.runtime

const toolFace = (event: ToolStarted): ToolFace => {
  const title = stringField(event.host.display_title)
  const icon = stringField(event.host.icon)
  const noun = stringField(event.host.noun)
  const source = stringField(event.host.source)
  const parent = stringField(event.parent_id)
  return {
    parent:
      parent === undefined
        ? { kind: TOOL_PARENT.root }
        : { kind: TOOL_PARENT.child, parent_id: parent },
    display_name: stringField(event.host.display_name) ?? event.name,
    title:
      title === undefined
        ? { kind: TOOL_TITLE.untitled }
        : { kind: TOOL_TITLE.titled, text: title },
    kind: toolKindOf(event.host.kind),
    icon: icon === undefined ? { kind: TOOL_ICON.plain } : { kind: TOOL_ICON.icon, name: icon },
    noun: noun === undefined ? { kind: TOOL_NOUN.unnamed } : { kind: TOOL_NOUN.noun, text: noun },
    source:
      source === undefined
        ? { kind: TOOL_SOURCE.unsourced }
        : { kind: TOOL_SOURCE.source, name: source },
    presentation: presentationOf(event.host.presentation),
    execution: executionOf(event)
  }
}

const toolStartEvents = (event: ToolStarted): ReadonlyArray<ChatEventBatch> => {
  const execution = executionOf(event)
  return [
    [
      {
        type: "TOOL_CALL_START",
        tool_call_id: event.tool_id,
        tool_call_name: event.name,
        ...toolFace(event)
      }
    ],
    [
      {
        type: "TOOL_CALL_ARGS",
        tool_call_id: event.tool_id,
        delta: JSON.stringify(event.args),
        execution
      }
    ],
    [{ type: "TOOL_CALL_END", tool_call_id: event.tool_id, execution }]
  ]
}

const toolResultEvent = (event: ToolCompleted): ToolEvent<"TOOL_CALL_RESULT"> => {
  const action = actionCallView(event.name, event.tool_id, event.host)
  return {
    type: "TOOL_CALL_RESULT",
    tool_call_id: event.tool_id,
    name: event.name,
    content: event.result,
    preview: event.preview,
    display_name: stringField(event.host.display_name) ?? event.name,
    kind: toolKindOf(event.host.kind),
    is_error: event.is_error,
    retry: toolRetry(event.retryable),
    duration_ms: event.duration_ms,
    data: toolData(projectActionData(event.name, event.tool_id, event)),
    source_refs: Array.isArray(event.host.source_refs) ? event.host.source_refs : [],
    gmail_send:
      event.is_error || !GMAIL_SEND_TOOLS.has(action?.name ?? event.name)
        ? { kind: GMAIL_SEND.unconfirmed }
        : gmailSend(event.data),
    execution: executionOf(event)
  }
}

export const toolProgressEvent = (request: {
  readonly toolCallId: string
  readonly message: string
  readonly data?: unknown
}): ToolEvent<"TOOL_CALL_PROGRESS"> => ({
  type: "TOOL_CALL_PROGRESS",
  tool_call_id: request.toolCallId,
  message: request.message,
  data: toolData(request.data),
  execution: TOOL_EXECUTION.runtime
})

export const toolOutputEvent = (request: {
  readonly toolCallId: string
  readonly stream: "stdout" | "stderr"
  readonly delta: string
}): ToolEvent<"TOOL_CALL_OUTPUT_DELTA"> => ({
  type: "TOOL_CALL_OUTPUT_DELTA",
  tool_call_id: request.toolCallId,
  stream: request.stream,
  delta: request.delta,
  execution: TOOL_EXECUTION.runtime
})

export const toolWaitingEvent = (toolCallId: string): ToolEvent<"TOOL_CALL_WAITING"> => ({
  type: "TOOL_CALL_WAITING",
  tool_call_id: toolCallId,
  execution: TOOL_EXECUTION.runtime
})

export const coalesceEventBatches = (
  batches: ReadonlyArray<ChatEventBatch>
): ReadonlyArray<ChatEventBatch> => {
  const output: ChatProjectionEvent[][] = []
  let pending: ChatProjectionEvent[] = []
  let sawLive = false
  for (const batch of batches) {
    for (const event of batch) {
      const live = isEphemeralChatEvent(event)
      if (!live && sawLive) {
        output.push(pending)
        pending = []
        sawLive = false
      }
      pending.push(event)
      sawLive ||= live
    }
  }
  if (pending.length > 0) output.push(pending)
  return output
}

export interface LoopEventMapper {
  readonly map: (event: AgentEvent) => ReadonlyArray<ChatEventBatch>
  readonly noteMessages: (
    messages: ReadonlyArray<Readonly<Record<string, unknown>>>,
    options?: { readonly seedTurnId?: string }
  ) => void
  readonly flushPending: () => ReadonlyArray<ChatEventBatch>
  readonly reconcileDelivered: (
    messages: ReadonlyArray<Readonly<Record<string, unknown>>>,
    skipMessageIds?: ReadonlySet<string>
  ) => ReadonlyArray<ChatEventBatch>
  readonly finalText: (messageId: string | null, content: string) => ReadonlyArray<ChatEventBatch>
  readonly hasEnded: (messageId: string | null) => boolean
  readonly superseded: (finish: RunFinish) => ReadonlyArray<string>
}

interface RunFinish {
  readonly stopReason: StopReason
  readonly terminalTextId: string | null
  readonly text: string
}

interface HistoryRecord {
  readonly role: string
  readonly message_id?: unknown
  readonly rejected_message_ids?: unknown
}

export const answerFixInHistory = (
  messages: ReadonlyArray<HistoryRecord>,
  runRecords: ReadonlySet<string>
): ReadonlyArray<string> =>
  messages.flatMap((message) => {
    const rejected = message.rejected_message_ids
    if (
      message.role !== ROLE.interaction ||
      typeof message.message_id !== "string" ||
      !Array.isArray(rejected) ||
      rejected.length === 0 ||
      !rejected.every((id): id is string => typeof id === "string" && runRecords.has(id))
    )
      return []
    return [...rejected, message.message_id]
  })

interface TerminalCandidate {
  readonly role: string
  readonly message_id: string
  readonly content?: unknown
}

export const terminalTextAnchor = (messages: ReadonlyArray<TerminalCandidate>): string | null => {
  let anchor: string | null = null
  for (const message of [...messages].reverse()) {
    if (message.role !== ROLE.assistant) break
    if (typeof message.content === "string" && message.content.length > 0) {
      anchor = message.message_id
    }
  }
  return (
    anchor ??
    [...messages].reverse().find((message) => message.role === ROLE.assistant)?.message_id ??
    null
  )
}

export interface LoopEventMapperOptions {
  readonly bufferBubbles?: boolean
  readonly explicitMessaging?: boolean
}

export const makeLoopEventMapper = (
  assistantMessageId: string,
  runId: string,
  priorSuperseded: ReadonlyArray<string> = [],
  options?: LoopEventMapperOptions
): LoopEventMapper => {
  const explicitMessaging = options?.explicitMessaging === true
  const startedTextIds = new Set(explicitMessaging ? [] : [assistantMessageId])
  const textRecordIds = new Map<string, string>()
  const endedTextIds = new Set<string>()
  const endedTextOrder: Array<string> = []
  const finalIds = new Set<string>()
  const currentText = new Map<string, string>()
  const currentReasoning = new Map<string, string>()
  const supersededIds: Array<string> = [...priorSuperseded]
  const bubbles =
    !explicitMessaging && options?.bufferBubbles === true ? makeTextBubbleBuffer() : undefined
  const toolCallOwnerIds = new Map<string, string>()
  const ownerNextSlot = new Map<string, number>()
  const ownerEmittedIds = new Map<string, Set<string>>()
  const completedSendToolIds = new Set<string>()
  const pendingSendMessages = new Map<
    string,
    {
      readonly toolId: string
      readonly ownerId: string
      rawArgs: string
      ended: boolean
      heldText: string | null
      messageId: string | null
    }
  >()

  const allocateBubbleId = (ownerId: string): string => {
    const slot = (ownerNextSlot.get(ownerId) ?? 0) + 1
    ownerNextSlot.set(ownerId, slot)
    const messageId = slot === 1 ? ownerId : `${ownerId}-text-${slot}`
    textRecordIds.set(messageId, ownerId)
    const emitted = ownerEmittedIds.get(ownerId) ?? new Set<string>()
    emitted.add(messageId)
    ownerEmittedIds.set(ownerId, emitted)
    return messageId
  }

  const clearBubbleState = (ownerId: string, messageId: string): void => {
    const emitted = ownerEmittedIds.get(ownerId)
    if (emitted !== undefined) {
      emitted.delete(messageId)
      if (emitted.size === 0) ownerEmittedIds.delete(ownerId)
    }
    textRecordIds.delete(messageId)
    currentText.delete(messageId)
    startedTextIds.delete(messageId)
  }

  const finishBubble = (
    ownerId: string,
    messageId: string,
    text: string,
    alreadyStarted: boolean
  ): ChatEventBatch => {
    if (!endedTextIds.has(messageId)) endedTextOrder.push(messageId)
    endedTextIds.add(messageId)
    currentText.set(messageId, text)
    if (alreadyStarted) {
      return [{ type: "TEXT_MESSAGE_END", message_id: messageId, ...messageEnd(text) }]
    }
    const start = textStart(messageId, ownerId, true)
    return [
      ...(start === null ? [] : [start]),
      { type: "TEXT_MESSAGE_CONTENT", message_id: messageId, delta: text },
      { type: "TEXT_MESSAGE_END", message_id: messageId, ...messageEnd(text) }
    ]
  }

  const textId = (messageId: string | null): string => messageId ?? assistantMessageId
  const textStart = (
    messageId: string,
    recordId?: string,
    singleBubble?: true
  ): ChatProjectionEvent | null => {
    if (startedTextIds.has(messageId)) return null
    startedTextIds.add(messageId)
    return {
      type: "TEXT_MESSAGE_START",
      message_id: messageId,
      record: {
        kind: singleBubble === true ? STREAM_RECORD.bubble : STREAM_RECORD.part,
        record_id: recordId ?? textRecordIds.get(messageId) ?? messageId
      },
      role: ROLE.assistant
    }
  }
  const textContent = (messageId: string, content: string): ReadonlyArray<ChatEventBatch> => {
    if (content.length === 0) return []
    currentText.set(messageId, (currentText.get(messageId) ?? "") + content)
    const chunks = bubbles === undefined ? [content] : bubbles.push(messageId, content)
    if (chunks.length === 0) return []
    const batches: Array<ChatEventBatch> = []
    for (const chunk of chunks) {
      const start = textStart(messageId)
      batches.push([
        ...(start === null ? [] : [start]),
        {
          type: "TEXT_MESSAGE_CONTENT",
          message_id: messageId,
          delta: chunk
        }
      ])
    }
    return batches
  }

  const noteMessages = (
    messages: ReadonlyArray<Readonly<Record<string, unknown>>>,
    noteOptions?: { readonly seedTurnId?: string }
  ): void => {
    for (const message of messages) {
      if (message.role !== ROLE.assistant || typeof message.message_id !== "string") continue
      if (Array.isArray(message.tool_calls)) {
        for (const call of message.tool_calls) {
          if (isRecord(call) && typeof call["id"] === "string") {
            toolCallOwnerIds.set(call["id"], message.message_id)
          }
        }
      }
      if (noteOptions?.seedTurnId !== undefined && message.turn_id === noteOptions.seedTurnId) {
        const alreadyDeliveredIds = deliveredCallIdsOf(message)
        for (const callId of alreadyDeliveredIds) completedSendToolIds.add(callId)
        const alreadyDelivered = alreadyDeliveredIds.size
        if (alreadyDelivered > (ownerNextSlot.get(message.message_id) ?? 0)) {
          ownerNextSlot.set(message.message_id, alreadyDelivered)
        }
      }
    }
  }

  const drainReadyPending = (ownerId: string): Array<ChatEventBatch> => {
    const batches: Array<ChatEventBatch> = []
    for (const pending of pendingSendMessages.values()) {
      if (pending.ownerId !== ownerId || pending.messageId !== null) continue
      if (!pending.ended || pending.heldText === null) break
      const messageId = allocateBubbleId(ownerId)
      pending.messageId = messageId
      currentText.set(messageId, pending.heldText)
      const start = textStart(messageId, ownerId, true)
      batches.push([
        ...(start === null ? [] : [start]),
        { type: "TEXT_MESSAGE_CONTENT", message_id: messageId, delta: pending.heldText }
      ])
    }
    return batches
  }

  const startPendingSend = (event: ToolInputStarted): ReadonlyArray<ChatEventBatch> => {
    if (!explicitMessaging || event.name !== SEND_MESSAGE_TOOL_NAME) return []
    if (pendingSendMessages.has(event.tool_id)) return []
    const ownerId =
      event.message_id ??
      toolCallOwnerIds.get(event.tool_id) ??
      (completedSendToolIds.size === 0 && pendingSendMessages.size === 0
        ? assistantMessageId
        : `send:${event.tool_id}`)
    pendingSendMessages.set(event.tool_id, {
      toolId: event.tool_id,
      ownerId,
      rawArgs: "",
      ended: false,
      heldText: null,
      messageId: null
    })
    return []
  }

  const collectPendingSend = (event: ToolInputDelta): ReadonlyArray<ChatEventBatch> => {
    if (!explicitMessaging) return []
    const pending = pendingSendMessages.get(event.tool_id)
    if (pending !== undefined) pending.rawArgs += event.delta
    return []
  }

  const emitPendingSend = (event: ToolInputEnded): ReadonlyArray<ChatEventBatch> => {
    if (!explicitMessaging) return []
    const pending = pendingSendMessages.get(event.tool_id)
    if (pending === undefined || pending.messageId !== null) return []
    pending.ended = true
    const text = extractDeliveredTextFromArgs(pending.rawArgs)
    if (text !== undefined && !text.includes(ANSWER_UI_FENCE)) pending.heldText = text
    return drainReadyPending(pending.ownerId)
  }

  const abortPendingSend = (toolId: string): ReadonlyArray<ChatEventBatch> => {
    const pending = pendingSendMessages.get(toolId)
    if (pending === undefined) return []
    pendingSendMessages.delete(toolId)
    const batches: Array<ChatEventBatch> = []
    if (pending.messageId !== null) {
      clearBubbleState(pending.ownerId, pending.messageId)
      batches.push([
        {
          type: "model_response_reset",
          message_ids: [pending.messageId],
          tool_call_ids: [toolId]
        }
      ])
    }
    batches.push(...drainReadyPending(pending.ownerId))
    return batches
  }

  const deliveredTextBatches = (event: ToolCompleted): ReadonlyArray<ChatEventBatch> => {
    if (!explicitMessaging || event.name !== SEND_MESSAGE_TOOL_NAME) return []
    if (event.is_error) return abortPendingSend(event.tool_id)
    const delivered = isRecord(event.data) ? event.data["delivered_text"] : undefined
    if (typeof delivered !== "string" || delivered.length === 0)
      return abortPendingSend(event.tool_id)
    const pending = pendingSendMessages.get(event.tool_id)
    pendingSendMessages.delete(event.tool_id)
    const ownerId =
      pending?.ownerId ??
      toolCallOwnerIds.get(event.tool_id) ??
      (completedSendToolIds.size === 0 ? assistantMessageId : `send:${event.tool_id}`)
    completedSendToolIds.add(event.tool_id)
    const existingId = pending?.messageId ?? null
    const messageId = existingId ?? allocateBubbleId(ownerId)
    return [
      finishBubble(ownerId, messageId, delivered, existingId !== null),
      ...drainReadyPending(ownerId)
    ]
  }

  const map = (event: AgentEvent): ReadonlyArray<ChatEventBatch> => {
    switch (event._tag) {
      case AGENT_EVENT_TAG.textStarted: {
        if (explicitMessaging) return []
        const messageId = textId(event.message_id)
        if (bubbles !== undefined) {
          textRecordIds.set(messageId, event.record_id)
          return []
        }
        const start = textStart(messageId, event.record_id)
        return start === null ? [] : [[start]]
      }
      case AGENT_EVENT_TAG.textEnded: {
        if (explicitMessaging) return []
        const messageId = textId(event.message_id)
        const pending = bubbles?.flush(messageId) ?? ""
        if (event.content.length === 0 && (currentText.get(messageId) ?? "").length === 0) return []
        if (!endedTextIds.has(messageId)) endedTextOrder.push(messageId)
        endedTextIds.add(messageId)
        currentText.set(messageId, event.content)
        const start = pending.length > 0 || event.content.length > 0 ? textStart(messageId) : null
        return [
          [
            ...(start === null ? [] : [start]),
            ...(pending.length > 0
              ? [
                  {
                    type: "TEXT_MESSAGE_CONTENT" as const,
                    message_id: messageId,
                    delta: pending
                  }
                ]
              : []),
            {
              type: "TEXT_MESSAGE_END",
              message_id: messageId,
              ...messageEnd(event.content)
            }
          ]
        ]
      }
      case AGENT_EVENT_TAG.textPhaseResolved:
        if (explicitMessaging) return []
        if (event.phase === ASSISTANT_TEXT_PHASE.finalAnswer) finalIds.add(textId(event.message_id))
        return [
          [
            {
              type: "TEXT_MESSAGE_PHASE",
              message_id: textId(event.message_id),
              phase: event.phase
            }
          ]
        ]
      case AGENT_EVENT_TAG.textDelta:
        if (explicitMessaging) return []
        return textContent(textId(event.message_id), event.content)
      case AGENT_EVENT_TAG.reasoningStarted:
        return [
          [
            {
              type: "REASONING_MESSAGE_START",
              message_id: event.message_id,
              record: { kind: STREAM_RECORD.part, record_id: event.record_id },
              role: "reasoning"
            }
          ]
        ]
      case AGENT_EVENT_TAG.reasoningDelta: {
        if (event.content.length === 0) return []
        currentReasoning.set(
          event.message_id,
          (currentReasoning.get(event.message_id) ?? "") + event.content
        )
        return [
          [
            {
              type: "REASONING_MESSAGE_CONTENT",
              message_id: event.message_id,
              delta: event.content
            }
          ]
        ]
      }
      case AGENT_EVENT_TAG.reasoningEnded: {
        const content = currentReasoning.get(event.message_id)
        currentReasoning.delete(event.message_id)
        return [
          [
            {
              type: "REASONING_MESSAGE_END",
              message_id: event.message_id,
              ...messageEnd(content)
            }
          ]
        ]
      }
      case AGENT_EVENT_TAG.inputTaken:
        return [[{ type: "input_taken", run_id: runId }]]
      case AGENT_EVENT_TAG.modelStreamRetry:
        return [
          [
            {
              type: "stream_retry",
              run_id: runId,
              attempt: event.attempt,
              max_attempts: event.max_attempts
            }
          ]
        ]
      case AGENT_EVENT_TAG.modelResponseReset: {
        const incomingIds = new Set<string>(event.message_ids)
        const resetIds = new Set<string>(incomingIds)
        for (const ownerId of incomingIds) {
          for (const emittedId of ownerEmittedIds.get(ownerId) ?? []) resetIds.add(emittedId)
          ownerEmittedIds.delete(ownerId)
          ownerNextSlot.delete(ownerId)
        }
        const affectedOwners = new Set<string>()
        for (const pending of [...pendingSendMessages.values()]) {
          if (event.tool_call_ids.includes(pending.toolId) || incomingIds.has(pending.ownerId)) {
            pendingSendMessages.delete(pending.toolId)
            affectedOwners.add(pending.ownerId)
            if (pending.messageId !== null) {
              clearBubbleState(pending.ownerId, pending.messageId)
              resetIds.add(pending.messageId)
            }
          }
        }
        for (const sourceId of resetIds) {
          bubbles?.reset(sourceId)
          textRecordIds.delete(sourceId)
          startedTextIds.delete(sourceId)
          endedTextIds.delete(sourceId)
          finalIds.delete(sourceId)
          currentText.delete(sourceId)
          currentReasoning.delete(sourceId)
          const endedAt = endedTextOrder.indexOf(sourceId)
          if (endedAt >= 0) endedTextOrder.splice(endedAt, 1)
        }
        const trailing: Array<ChatEventBatch> = []
        for (const ownerId of affectedOwners) {
          if (!incomingIds.has(ownerId)) trailing.push(...drainReadyPending(ownerId))
        }
        return [
          [
            {
              type: "model_response_reset",
              message_ids: [...resetIds],
              tool_call_ids: [...event.tool_call_ids]
            }
          ],
          ...trailing
        ]
      }
      case AGENT_EVENT_TAG.finalTextSuperseded:
        supersededIds.push(...event.message_ids, event.correction_message_id)
        return [
          [
            {
              type: "final_text_superseded",
              run_id: runId,
              message_ids: [...event.message_ids],
              state: "retrying"
            }
          ]
        ]
      case AGENT_EVENT_TAG.toolInputStarted:
        return startPendingSend(event)
      case AGENT_EVENT_TAG.toolInputDelta:
        return collectPendingSend(event)
      case AGENT_EVENT_TAG.toolInputEnded:
        return emitPendingSend(event)
      case AGENT_EVENT_TAG.toolStarted:
        return toolStartEvents(event)
      case AGENT_EVENT_TAG.toolCompleted:
        return [[toolResultEvent(event)], ...deliveredTextBatches(event)]
      case AGENT_EVENT_TAG.toolPaused:
        return event.name === RUN_ACTION_TOOL ? [[toolWaitingEvent(event.tool_id)]] : []
      case AGENT_EVENT_TAG.toolProgress:
        return [
          [
            toolProgressEvent({
              toolCallId: event.tool_call_id,
              message: event.message,
              data: event.data
            })
          ]
        ]
    }
  }

  const flushPending = (): ReadonlyArray<ChatEventBatch> => {
    if (explicitMessaging) {
      const resetMessageIds: Array<string> = []
      const resetToolIds: Array<string> = []
      for (const pending of pendingSendMessages.values()) {
        if (pending.messageId !== null) {
          clearBubbleState(pending.ownerId, pending.messageId)
          resetMessageIds.push(pending.messageId)
          resetToolIds.push(pending.toolId)
        }
      }
      pendingSendMessages.clear()
      return resetMessageIds.length === 0
        ? []
        : [
            [
              {
                type: "model_response_reset",
                message_ids: resetMessageIds,
                tool_call_ids: resetToolIds
              }
            ]
          ]
    }
    if (bubbles === undefined) return []
    const batches: Array<ChatEventBatch> = []
    for (const { messageId, delta } of bubbles.flushAll()) {
      const start = textStart(messageId)
      batches.push([
        ...(start === null ? [] : [start]),
        {
          type: "TEXT_MESSAGE_CONTENT",
          message_id: messageId,
          delta
        }
      ])
    }
    return batches
  }

  const reconcileDelivered = (
    messages: ReadonlyArray<Readonly<Record<string, unknown>>>,
    skipMessageIds?: ReadonlySet<string>
  ): ReadonlyArray<ChatEventBatch> => {
    if (!explicitMessaging) return []
    const batches: Array<ChatEventBatch> = []
    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index]
      if (
        message === undefined ||
        message.role !== ROLE.assistant ||
        message.superseded === true ||
        typeof message.message_id !== "string"
      )
        continue
      if (skipMessageIds?.has(message.message_id)) continue
      const deliveredIds = deliveredCallIdsForAssistantAt(messages, index)
      for (const call of deliveredSendMessageCalls(message.tool_calls, deliveredIds)) {
        if (completedSendToolIds.has(call.toolCallId)) continue
        completedSendToolIds.add(call.toolCallId)
        batches.push(
          finishBubble(message.message_id, allocateBubbleId(message.message_id), call.text, false)
        )
      }
    }
    return batches
  }

  return {
    map,
    noteMessages,
    flushPending,
    reconcileDelivered,
    finalText: (sourceId, content) => {
      if (explicitMessaging || content.length === 0) return []
      const messageId = textId(sourceId)
      bubbles?.flush(messageId)
      const turnStart = endedTextOrder.indexOf(messageId)
      const turnIds = turnStart < 0 ? [] : endedTextOrder.slice(turnStart)
      const answerIds = turnIds.filter((id) => finalIds.has(id))
      const streamed = (answerIds.length > 0 ? answerIds : turnIds)
        .map((id) => currentText.get(id) ?? "")
        .join("")
      if (turnIds.length > 0 && streamed.trim() === content.trim()) return []
      if (turnIds.length > 1) {
        for (const id of turnIds) {
          startedTextIds.delete(id)
          endedTextIds.delete(id)
          finalIds.delete(id)
          currentText.delete(id)
        }
        endedTextOrder.splice(turnStart, turnIds.length)
        const start = textStart(messageId)
        endedTextOrder.push(messageId)
        endedTextIds.add(messageId)
        currentText.set(messageId, content)
        return [
          [
            { type: "model_response_reset", message_ids: turnIds, tool_call_ids: [] },
            ...(start === null ? [] : [start]),
            { type: "TEXT_MESSAGE_END", message_id: messageId, ...messageEnd(content) }
          ]
        ]
      }
      const targetId = turnIds.at(-1) ?? messageId
      if (currentText.get(targetId) === content) return []
      const start = textStart(targetId)
      if (!endedTextIds.has(targetId)) endedTextOrder.push(targetId)
      endedTextIds.add(targetId)
      currentText.set(targetId, content)
      return [
        [
          ...(start === null ? [] : [start]),
          { type: "TEXT_MESSAGE_END", message_id: targetId, ...messageEnd(content) }
        ]
      ]
    },
    hasEnded: (sourceId) => explicitMessaging || endedTextIds.has(textId(sourceId)),
    superseded: (finish) => {
      const ids = new Set(supersededIds)
      const fixStands =
        finish.stopReason === StopReason.END_TURN &&
        finish.text.trim().length > 0 &&
        finish.terminalTextId !== null &&
        !ids.has(finish.terminalTextId)
      return fixStands ? [...ids] : []
    }
  }
}
