import {
  ANSWER_SHAPE,
  APPROVAL_REPLY,
  APPROVED_AS,
  ARGUMENT_EDITS,
  CANCEL_TARGET,
  CHAT_CAPTURE,
  CHAT_SENT_FROM,
  CONNECTION_RESULT,
  DECISION_ASKED,
  FOLDER_ATTACH,
  GRANT_LIST,
  QUEUED_FAILURE,
  RECEIPT_RUN,
  RELAY_COMMAND,
  REQUESTED_MODE,
  SENT_FROM,
  STANDING_GRANT,
  TOOL_DECISION,
  chatDelivery,
  historyWindow,
  turnWorkWindow,
  type ChatApprovalMode,
  type ChatSentFrom,
  type QueuedChatMessage
} from "@arden-hq/protocol/chat"
import {
  CHAT_OPEN_TIMING_REQUEST_HEADER,
  CHAT_OPEN_TIMING_REQUESTED,
  CHAT_OPEN_TIMING_RESPONSE_HEADER
} from "@arden-hq/protocol/chat-open-timing"
import {
  CancelRequestSchema,
  CancelResponseSchema,
  ChatAcknowledgementSchema,
  ChatReceiptResponseSchema,
  ChatRequestSchema,
  ConnectionResultRequestSchema,
  ConnectionResumeResponseSchema,
  EnqueueChatMessageRequestSchema,
  HistoryQuerySchema,
  HistoryResponseSchema,
  QueuedCancelResponseSchema,
  QueuedChatMessageSchema,
  QueuedChatMessagesSchema,
  ReorderChatQueueRequestSchema,
  ToolCallQuerySchema,
  ToolCallResponseSchema,
  ToolResultRequestSchema,
  ToolResultValueQuerySchema,
  ToolResultValueResponseSchema,
  TurnDetailsQuerySchema,
  TurnDetailsResponseSchema,
  TurnWorkQuerySchema,
  TurnWorkResponseSchema
} from "@arden-hq/protocol/effect/chat"
import {
  HandCaptureRequestSchema,
  HandCaptureResponseSchema
} from "@arden-hq/protocol/effect/sessions"
import { commandLineApprovalMode } from "@arden-hq/protocol/permissions"
import { DECISION_DELIVERY } from "@arden-hq/protocol/runs"
import { grantedOnlyInTheApp } from "@arden-hq/protocol/tools"
import { Effect, Option, Schema } from "effect"
import { ChatEventStream } from "../../chat/events.js"
import { ChatHistory, stripHistoryRawMessages } from "../../chat/history.js"
import {
  ChatHistoryInvalidCursor,
  ChatSessionNotFound,
  ChatTurnNotFound,
  type ChatHistoryFailure
} from "../../chat/history-errors.js"
import { ChatMessage } from "../../chat/message.js"
import {
  CHAT_MESSAGE_FAILURE,
  ChatMessageConflictError,
  mapToolStoreError,
  type ChatMessageFailure
} from "../../chat/message-errors.js"
import { formatChatOpenServerTiming } from "../../chat/open-timing.js"
import { QueueHold } from "../../chat/queue-dispatch-runtime.js"
import { ServerConfig } from "../../config/service.js"
import { connectionChecks } from "../../connections/check.js"
import { CONNECTION_CHECK_FAILURE, type ConnectionCheckError } from "../../connections/recovery.js"
import { ModelProviderService } from "../../models/provider.js"
import { StructuredCompletion } from "../../models/structured-completion.js"
import { outputSchemaProblem } from "../../models/structured-output.js"
import {
  CHAT_WRITE_FAILURE,
  ChatWriteConflictError,
  ChatWriteStore,
  type ChatQueuedMessage,
  type ChatWriteFailure
} from "../../persistence/chat/store.js"
import { ModelStore } from "../../persistence/models/store.js"
import { SessionStore } from "../../persistence/sessions/store.js"
import { SpaceStore } from "../../persistence/spaces/store.js"
import { SummaryStore } from "../../persistence/summaries/store.js"
import { ToolHistoryQueries } from "../../persistence/tools/history-queries.js"
import {
  TOOL_STORE_FAILURE,
  ToolExecutionStore,
  ToolExecutionStoreError
} from "../../persistence/tools/store.js"
import { WorkStore } from "../../persistence/work/store.js"
import { makeCaptureRouter, ROUTER_DECISION, type RouterDecision } from "../../routing/capture.js"
import { keptCapture, makeSessionCreation } from "../../sessions/create.js"
import { DEFERRED_DECISION, DeferredCalls } from "../../tools/deferred-calls.js"
import { ServerToolRegistry } from "../../tools/registry.js"
import {
  badRequest,
  conflict,
  internalError,
  notFound,
  OutputSchemaRejected,
  serviceUnavailable,
  StoreConflict,
  storeErrorToHttp,
  StoreInvalid,
  unprocessable
} from "../errors.js"
import { isRequestId } from "../middleware/core.js"
import { CallerIsTheApp, LOCAL_CALLER, LocalCaller } from "../middleware/local-only.js"
import { defineRoutes, RawResponse, sseResponse } from "../route.js"

const PHONE_NEEDS_UPDATE = "Update Arden on your iPhone to approve or deny from it."
const sessionIdParam = { sessionId: Schema.NonEmptyString }

const historyError = (error: ChatHistoryFailure) => {
  if (error instanceof ChatHistoryInvalidCursor) return badRequest()
  if (error instanceof ChatSessionNotFound || error instanceof ChatTurnNotFound) return notFound()
  return internalError(error)
}

const messageError = (error: ChatMessageFailure) => {
  if (error instanceof ChatMessageConflictError) return new StoreConflict({ detail: error.message })
  if (error.reason === CHAT_MESSAGE_FAILURE.runner) return internalError(error)
  return storeErrorToHttp({ reason: error.reason, message: error.message })
}

const queueError = (error: ChatWriteFailure) => {
  if (error instanceof ChatWriteConflictError) return new StoreConflict({ detail: error.message })
  if (error.reason === CHAT_WRITE_FAILURE.terminal) return internalError(error)
  return storeErrorToHttp({ reason: error.reason, message: error.message })
}

const connectionStoreError = (error: ToolExecutionStoreError) =>
  error.reason === TOOL_STORE_FAILURE.blocked
    ? new StoreConflict({ detail: error.message })
    : storeErrorToHttp({ reason: error.reason, message: error.message })

const connectionCheckError = (error: ConnectionCheckError) => {
  if (error.reason === CONNECTION_CHECK_FAILURE.rejected) return unprocessable()
  if (error.reason === CONNECTION_CHECK_FAILURE.unavailable) return serviceUnavailable()
  return internalError(error)
}

const queuedMessageResponse = (message: ChatQueuedMessage): QueuedChatMessage => ({
  client_id: message.clientId,
  message: message.message,
  images: message.images.map((image) => ({
    type: "image" as const,
    media_type: image.mediaType,
    data: image.data
  })),
  enqueued_at: message.enqueuedAt,
  sent_from:
    message.sentFrom === undefined
      ? { kind: SENT_FROM.typed }
      : { kind: SENT_FROM.surface, surface: message.sentFrom },
  failure:
    message.failedReason === undefined
      ? { kind: QUEUED_FAILURE.none }
      : { kind: QUEUED_FAILURE.failed, reason: message.failedReason }
})

const chatEventLastEventIdSchema = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0)
)

const chatEventQuery = Schema.Struct({
  after_seq: Schema.optionalKey(chatEventLastEventIdSchema)
})

const decodeChatLastEventId = (value: string | undefined) =>
  value === undefined
    ? Effect.succeed(undefined)
    : Schema.decodeUnknownEffect(chatEventLastEventIdSchema)(value).pipe(
        Effect.mapError(badRequest)
      )

export const chatRoutes = defineRoutes(
  Effect.gen(function* () {
    const message = yield* ChatMessage
    const queueHold = yield* QueueHold
    const models = yield* ModelProviderService
    const history = yield* ChatHistory
    const events = yield* ChatEventStream
    const toolRegistry = yield* ServerToolRegistry
    const deferred = yield* DeferredCalls
    const toolHistory = yield* ToolHistoryQueries
    const tools = yield* ToolExecutionStore
    const checkConnection = yield* connectionChecks
    const writes = yield* ChatWriteStore
    const sessionStore = yield* SessionStore
    const creation = makeSessionCreation({ store: sessionStore, models: yield* ModelStore })
    const routeCapture = makeCaptureRouter({
      spaces: yield* SpaceStore,
      work: yield* WorkStore,
      sessions: sessionStore,
      summaries: yield* SummaryStore,
      completion: yield* StructuredCompletion
    })
    const fixedApprovalMode = (yield* ServerConfig).approvalMode

    const refuseAppOnlyGrant = Effect.fn("ChatRoutes.refuseAppOnlyGrant")(function* (payload: {
      readonly run_id: string
      readonly tool_id: string
      readonly approved?: boolean | undefined
    }) {
      if (payload.approved !== true || (yield* CallerIsTheApp)) return
      const identity = { runId: payload.run_id, toolCallId: payload.tool_id }
      const toolName = yield* toolHistory.calledTool(identity)
      if (toolName === undefined)
        return yield* new ToolExecutionStoreError({
          operation: "resolve",
          reason: "not_found",
          message: "Nothing waits for this answer.",
          ...identity
        })
      const { tools: catalog } = yield* toolRegistry.catalog()
      if (!grantedOnlyInTheApp(catalog.find((tool) => tool.name === toolName)?.display)) return
      return yield* new ToolExecutionStoreError({
        operation: "resolve",
        reason: "conflict",
        message: "Grant this in Arden on your Mac.",
        ...identity
      })
    })

    const captureTarget = Effect.fn("ChatRoutes.captureTarget")(function* (
      decision: RouterDecision
    ) {
      if (decision.kind === ROUTER_DECISION.move)
        return { sessionId: decision.sessionId, name: decision.name }
      if (decision.kind === ROUTER_DECISION.keep) return undefined
      for (const space of [decision, ...decision.later]) {
        const opened = yield* sessionStore
          .ensureSpaceConversation(space.spaceId)
          .pipe(Effect.option)
        if (Option.isSome(opened)) return { sessionId: opened.value, name: space.spaceName }
      }
      return undefined
    })

    const sender = Effect.fn("ChatRoutes.sender")(function* (
      requested: ChatApprovalMode | undefined,
      sentFrom: ChatSentFrom | undefined
    ) {
      const caller = yield* LocalCaller
      if (fixedApprovalMode !== undefined)
        return {
          approvalMode: fixedApprovalMode,
          sentFrom: caller === LOCAL_CALLER.cli ? CHAT_SENT_FROM.cli : sentFrom
        }
      if (caller !== LOCAL_CALLER.cli) return { approvalMode: requested, sentFrom }
      return { approvalMode: commandLineApprovalMode(requested), sentFrom: CHAT_SENT_FROM.cli }
    })

    const capture = Effect.fn("ChatRoutes.capture")(function* (
      payload: typeof HandCaptureRequestSchema.Type
    ) {
      const image = { mediaType: payload.image.media_type, data: payload.image.data }
      const decision = yield* routeCapture({ image, note: payload.note })
      const target = yield* captureTarget(decision)
      if (target !== undefined) {
        const clientId = `capture:${payload.capture_id}`
        yield* message
          .send({
            sessionId: target.sessionId,
            clientId,
            message: payload.note,
            images: [image],
            announce: true,
            capture: "screenshot"
          })
          .pipe(Effect.mapError(messageError))
        return {
          kind: "moved" as const,
          session_id: target.sessionId,
          name: target.name,
          line: decision.kind === ROUTER_DECISION.keep ? "Added your screenshot." : decision.line,
          client_id: clientId
        }
      }
      const created = yield* creation({ origin: "capture" })
      yield* message
        .send({
          sessionId: created.sessionId,
          clientId: payload.capture_id,
          message: payload.note,
          images: [image],
          modelRole: "helper",
          announce: true,
          capture: "screenshot"
        })
        .pipe(Effect.mapError(messageError))
      return keptCapture(created.sessionId)
    })

    const cancel = Effect.fn("ChatRoutes.cancel")(function* (
      payload: typeof CancelRequestSchema.Type
    ) {
      const target =
        payload.kind === CANCEL_TARGET.run
          ? { runId: payload.run_id }
          : { sessionId: payload.session_id }
      if (payload.kind === CANCEL_TARGET.session && payload.hold_queue)
        yield* queueHold.hold(payload.session_id)
      return yield* message.cancel(target).pipe(
        Effect.map((result) => ({
          status: result.status,
          run_id: result.runId,
          cancel_requested: result.cancelRequested,
          found: true as const
        })),
        Effect.mapError(messageError)
      )
    })

    const connectionResult = Effect.fn("ChatRoutes.connectionResult")(function* (
      payload: typeof ConnectionResultRequestSchema.Type
    ) {
      const pending = yield* tools
        .pendingConnection({ runId: payload.run_id, toolCallId: payload.tool_id })
        .pipe(Effect.mapError(connectionStoreError))
      if (pending === null) return yield* notFound()
      if (pending.snapshot.connection_id !== payload.connection_id) return yield* conflict()
      if (payload.approved)
        yield* checkConnection(pending).pipe(Effect.mapError(connectionCheckError))
      if (pending.snapshot.decision_delivery === DECISION_DELIVERY.deferred) {
        const decided = yield* deferred
          .decide({
            runId: payload.run_id,
            toolCallId: payload.tool_id,
            approved: payload.approved,
            result: payload.result.kind === CONNECTION_RESULT.stated ? payload.result.text : ""
          })
          .pipe(Effect.mapError(connectionStoreError))
        if (decided !== DEFERRED_DECISION.decided) return yield* conflict()
        return { status: "ok" } as const
      }
      const fallback = payload.approved ? "connected" : "not now"
      return yield* message
        .resolveTool({
          runId: payload.run_id,
          toolId: payload.tool_id,
          approved: payload.approved,
          result: payload.result.kind === CONNECTION_RESULT.stated ? payload.result.text : fallback
        })
        .pipe(Effect.mapError(messageError))
    })

    const connectionResume = Effect.fn("ChatRoutes.connectionResume")(function* () {
      const pending = yield* tools
        .allPendingConnections()
        .pipe(Effect.mapError(connectionStoreError))
      const resumed = yield* Effect.filter(pending, (decision) =>
        Effect.gen(function* () {
          yield* checkConnection(decision)
          if (decision.snapshot.decision_delivery === DECISION_DELIVERY.deferred) {
            yield* deferred.decide({
              runId: decision.snapshot.run_id,
              toolCallId: decision.snapshot.tool_id,
              approved: true,
              result: ""
            })
          } else {
            yield* message.resolveTool({
              runId: decision.snapshot.run_id,
              toolId: decision.snapshot.tool_id,
              approved: true,
              result: "connected"
            })
          }
          return true
        }).pipe(
          Effect.catchTag("ConnectionCheckError", () => Effect.succeed(false)),
          Effect.catch((error) =>
            Effect.logWarning("Connection resume skipped a paused call", {
              runId: decision.snapshot.run_id,
              toolId: decision.snapshot.tool_id,
              error
            }).pipe(Effect.as(false))
          )
        )
      )
      return {
        resumed: resumed.map(({ snapshot }) => ({
          run_id: snapshot.run_id,
          tool_id: snapshot.tool_id,
          connection_id: snapshot.connection_id
        }))
      }
    })

    const openEvents = Effect.fn("ChatRoutes.events")(function* (
      sessionId: string,
      afterSeq: number | undefined,
      headers: Readonly<Record<string, string | undefined>>
    ) {
      const headerSequence = yield* decodeChatLastEventId(headers["last-event-id"])
      let cursor = headerSequence
      if (afterSeq !== undefined) {
        cursor = headerSequence === undefined ? afterSeq : Math.max(afterSeq, headerSequence)
      }
      const requestId = isRequestId(headers["x-request-id"]) ? headers["x-request-id"] : undefined
      const collectTiming =
        headers[CHAT_OPEN_TIMING_REQUEST_HEADER] === CHAT_OPEN_TIMING_REQUESTED &&
        requestId !== undefined
      const opened = yield* events
        .open({ sessionId, afterSeq: cursor, requestId, collectTiming })
        .pipe(Effect.catchTag("ChatStreamError", (error) => Effect.fail(internalError(error))))
      return sseResponse(
        opened.stream,
        opened.timings === undefined
          ? undefined
          : { [CHAT_OPEN_TIMING_RESPONSE_HEADER]: formatChatOpenServerTiming(opened.timings) }
      )
    })

    const sendChat = Effect.fn("ChatRoutes.send")(function* (
      payload: typeof ChatRequestSchema.Type
    ) {
      if (payload.session_id.trim() === "") return yield* badRequest()
      const route = models.current()
      const outputSchema =
        payload.output_schema.kind === ANSWER_SHAPE.schema
          ? payload.output_schema.schema
          : undefined
      const problem =
        outputSchema === undefined || route === undefined
          ? undefined
          : outputSchemaProblem(outputSchema, route.structuredOutputDialect)
      if (problem !== undefined) return yield* new OutputSchemaRejected({ detail: problem })
      const { approvalMode, sentFrom } = yield* sender(
        payload.approval_mode.kind === REQUESTED_MODE.mode ? payload.approval_mode.mode : undefined,
        payload.sent_from.kind === SENT_FROM.surface ? payload.sent_from.surface : undefined
      )
      const receipt = yield* message
        .send({
          sessionId: payload.session_id,
          clientId: payload.client_id,
          message: payload.message,
          ...(approvalMode === undefined ? {} : { approvalMode }),
          ...(sentFrom === undefined ? {} : { sentFrom }),
          ...(payload.approval_reply.kind === APPROVAL_REPLY.deny
            ? {
                approvalReply: {
                  runId: payload.approval_reply.run_id,
                  toolId: payload.approval_reply.tool_id,
                  askedAt: payload.approval_reply.asked_at
                }
              }
            : {}),
          ...(outputSchema === undefined ? {} : { outputSchema }),
          ...(payload.capture.kind === CHAT_CAPTURE.capture
            ? { capture: payload.capture.via }
            : {}),
          ...(payload.reply_to.length === 0
            ? {}
            : {
                replyTo: payload.reply_to.map((quoted) => ({
                  messageId: quoted.message_id,
                  role: quoted.role,
                  content: quoted.content
                }))
              }),
          ...(payload.images.length === 0
            ? {}
            : {
                images: payload.images.map((image) => ({
                  mediaType: image.media_type,
                  data: image.data
                }))
              })
        })
        .pipe(Effect.mapError(messageError), Effect.ensuring(queueHold.release(payload.session_id)))
      return {
        run:
          receipt.runId === null
            ? { kind: RECEIPT_RUN.none }
            : { kind: RECEIPT_RUN.run, run_id: receipt.runId },
        session_id: receipt.sessionId,
        status: receipt.status,
        delivery: chatDelivery(receipt.status),
        client_id: receipt.clientId
      }
    })

    const resolveTool = Effect.fn("ChatRoutes.resolveTool")(function* (
      payload: typeof ToolResultRequestSchema.Type
    ) {
      const caller = yield* LocalCaller
      const commandId =
        (caller === LOCAL_CALLER.phone || caller === LOCAL_CALLER.other) &&
        payload.command.kind === RELAY_COMMAND.command
          ? payload.command.id
          : undefined
      const { decision } = payload
      const askedAt = payload.asked.kind === DECISION_ASKED.at ? payload.asked.at : undefined
      if ((caller === LOCAL_CALLER.phone || commandId !== undefined) && askedAt === undefined)
        return yield* new StoreInvalid({ detail: PHONE_NEEDS_UPDATE })
      const approved =
        decision.kind === TOOL_DECISION.unstated
          ? undefined
          : decision.kind === TOOL_DECISION.approved
      const choices = {
        result: payload.result,
        ...(approved === undefined ? {} : { approved }),
        ...(decision.grant.kind === STANDING_GRANT.standing
          ? {
              grantStanding: true,
              ...(decision.grant.list === GRANT_LIST.cardDefault
                ? {}
                : { grantList: decision.grant.list })
            }
          : {}),
        ...(decision.kind === TOOL_DECISION.approved && decision.folder === FOLDER_ATTACH.attach
          ? { attachFolderToSpace: true }
          : {}),
        ...(decision.kind === TOOL_DECISION.approved &&
        decision.edits.kind === ARGUMENT_EDITS.edited
          ? { edits: { patch: decision.edits.arguments, apply: toolRegistry.applyApprovalEdits } }
          : {}),
        ...(decision.kind === TOOL_DECISION.approved && decision.as === APPROVED_AS.draft
          ? {
              alternative: {
                kind: APPROVED_AS.draft,
                offeredBy: toolRegistry.offersApprovalDraft
              }
            }
          : {}),
        ...(askedAt === undefined ? {} : { askedAt }),
        ...(commandId === undefined ? {} : { commandId })
      }
      return yield* refuseAppOnlyGrant({ ...payload, approved }).pipe(
        Effect.andThen(
          deferred.decide({ runId: payload.run_id, toolCallId: payload.tool_id, ...choices })
        ),
        Effect.mapError(mapToolStoreError),
        Effect.flatMap((decided) =>
          decided === DEFERRED_DECISION.decided
            ? Effect.succeed({ status: "ok" } as const)
            : message.resolveTool({
                runId: payload.run_id,
                toolId: payload.tool_id,
                ...choices
              })
        ),
        Effect.tapError((error) =>
          Effect.logError("Tool approval resolution failed", {
            runId: payload.run_id,
            toolId: payload.tool_id,
            error
          })
        ),
        Effect.mapError(messageError)
      )
    })

    const mapHistory =
      (label: string, meta: Record<string, string>) =>
      <A>(effect: Effect.Effect<A, ChatHistoryFailure>) =>
        effect.pipe(
          Effect.tapError((error) => Effect.logError(label, { ...meta, error })),
          Effect.mapError(historyError)
        )

    return {
      history,
      writes,
      capture,
      sendChat,
      cancel,
      resolveTool,
      connectionResult,
      connectionResume,
      openEvents,
      mapHistory
    }
  }),
  (r) => [
    r.post(
      "/captures",
      { success: HandCaptureResponseSchema, payload: HandCaptureRequestSchema },
      ({ payload }, { capture }) => capture(payload)
    ),
    r.post(
      "/chat/message",
      { success: ChatReceiptResponseSchema, payload: ChatRequestSchema },
      ({ payload }, { sendChat }) => sendChat(payload)
    ),
    r.post(
      "/cancel",
      { success: CancelResponseSchema, payload: CancelRequestSchema, status: 202 },
      ({ payload }, { cancel }) => cancel(payload)
    ),
    r.post(
      "/tools/result",
      { success: ChatAcknowledgementSchema, payload: ToolResultRequestSchema },
      ({ payload }, { resolveTool }) => resolveTool(payload)
    ),
    r.post(
      "/connections/result",
      { success: ChatAcknowledgementSchema, payload: ConnectionResultRequestSchema },
      ({ payload }, { connectionResult }) => connectionResult(payload)
    ),
    r.post(
      "/connections/resume",
      { success: ConnectionResumeResponseSchema },
      (_req, { connectionResume }) => connectionResume()
    ),
    r.get(
      "/session/history",
      { success: HistoryResponseSchema, query: HistoryQuerySchema },
      ({ query }, { history, mapHistory }) =>
        mapHistory("Chat history failed", { sessionId: query.session_id })(
          history
            .get({
              sessionId: query.session_id,
              limit: query.limit,
              window: historyWindow(query)
            })
            .pipe(Effect.map(stripHistoryRawMessages))
        )
    ),
    r.get(
      "/session/turn-work",
      { success: TurnWorkResponseSchema, query: TurnWorkQuerySchema },
      ({ query }, { history, mapHistory }) =>
        mapHistory("Chat turn work failed", { sessionId: query.session_id, turnId: query.turn_id })(
          history.getTurnWork({
            sessionId: query.session_id,
            turnId: query.turn_id,
            limit: query.limit,
            window: turnWorkWindow(query),
            view: query.view
          })
        )
    ),
    r.get(
      "/session/turn-details",
      { success: TurnDetailsResponseSchema, query: TurnDetailsQuerySchema },
      ({ query }, { history, mapHistory }) =>
        mapHistory("Chat turn details failed", {
          sessionId: query.session_id,
          turnId: query.turn_id
        })(history.getTurnDetails({ sessionId: query.session_id, turnId: query.turn_id }))
    ),
    r.get(
      "/session/tool-call",
      { success: ToolCallResponseSchema, query: ToolCallQuerySchema },
      ({ query }, { history, mapHistory }) =>
        mapHistory("Chat tool call lookup failed", {
          sessionId: query.session_id,
          toolCallId: query.tool_call_id
        })(
          history.getToolCall({
            sessionId: query.session_id,
            turnId: query.turn_id,
            toolCallId: query.tool_call_id
          })
        )
    ),
    r.get(
      "/sessions/:sessionId/tool-results/:toolCallId",
      {
        success: ToolResultValueResponseSchema,
        params: { sessionId: Schema.NonEmptyString, toolCallId: Schema.NonEmptyString },
        query: ToolResultValueQuerySchema
      },
      ({ params, query }, { history, mapHistory }) =>
        mapHistory("Tool result value lookup failed", {
          sessionId: params.sessionId,
          toolCallId: params.toolCallId
        })(
          history.getToolResultValue({
            sessionId: params.sessionId,
            toolCallId: params.toolCallId,
            path: query.path
          })
        )
    ),
    r.get(
      "/chat/events/:sessionId",
      { success: RawResponse, params: sessionIdParam, query: chatEventQuery },
      ({ params, query, request }, { openEvents }) =>
        openEvents(params.sessionId, query.after_seq, request.headers)
    ),
    r.get(
      "/sessions/:sessionId/queue",
      { success: QueuedChatMessagesSchema, params: sessionIdParam },
      ({ params }, { writes }) =>
        writes.listQueued(params.sessionId).pipe(
          Effect.map((messages) => ({
            session_id: params.sessionId,
            messages: messages.map(queuedMessageResponse)
          })),
          Effect.mapError(queueError)
        )
    ),
    r.post(
      "/sessions/:sessionId/queue",
      {
        success: QueuedChatMessageSchema,
        params: sessionIdParam,
        payload: EnqueueChatMessageRequestSchema
      },
      ({ params, payload }, { writes }) =>
        writes
          .enqueue({
            sessionId: params.sessionId,
            clientId: payload.client_id,
            message: payload.message,
            images: payload.images.map((image) => ({
              mediaType: image.media_type,
              data: image.data
            })),
            ...(payload.sent_from.kind === SENT_FROM.surface
              ? { sentFrom: payload.sent_from.surface }
              : {})
          })
          .pipe(Effect.map(queuedMessageResponse), Effect.mapError(queueError))
    ),
    r.put(
      "/sessions/:sessionId/queue",
      {
        success: QueuedChatMessagesSchema,
        params: sessionIdParam,
        payload: ReorderChatQueueRequestSchema
      },
      ({ params, payload }, { writes }) =>
        writes.reorderQueued({ sessionId: params.sessionId, clientIds: payload.client_ids }).pipe(
          Effect.map((messages) => ({
            session_id: params.sessionId,
            messages: messages.map(queuedMessageResponse)
          })),
          Effect.mapError(queueError)
        )
    ),
    r.delete(
      "/sessions/:sessionId/queue/:clientId",
      {
        success: QueuedCancelResponseSchema,
        params: { sessionId: Schema.NonEmptyString, clientId: Schema.NonEmptyString }
      },
      ({ params }, { writes }) =>
        writes.cancelQueued({ sessionId: params.sessionId, clientId: params.clientId }).pipe(
          Effect.mapError(queueError),
          Effect.flatMap((cancelled) =>
            cancelled
              ? Effect.succeed({ status: "cancelled" as const, client_id: params.clientId })
              : Effect.fail(notFound())
          )
        )
    )
  ]
)
