import type { ElevatedServiceTier } from "@arden-hq/protocol/models"
import type { ChatProjectionEvent } from "@arden-hq/protocol"
import { AUTOMATION_CONTEXT_MODE } from "@arden-hq/protocol/automations"
import { DateTime, Effect, Option, Schema } from "effect"
import { INTERACTION_KIND, INTERACTION_SOURCE, ROLE } from "@arden-hq/std/message-vocabulary"
import { QuestionAnswerSchema } from "@arden-hq/protocol/effect/chat"
import { RUN_ORIGIN } from "@arden-hq/protocol/runs"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"
import { SqlClient } from "effect/unstable/sql"
import {
  canDenyApprovalByReply,
  DECISION_ROUTE_SOURCE,
  isLastingRunError
} from "@arden-hq/protocol/chat"

import type { RunContext } from "../runs/stored-context.js"
import type { SessionLifecycleEvents } from "../sessions/events.js"
import { AGENT_MESSAGE_TOOL } from "../tools/tool-roles.js"
import { AutomationId } from "../automations/model.js"
import {
  CHAT_CONFLICT_KIND,
  CHAT_WRITE_FAILURE,
  CHAT_WRITE_STORED,
  ChatWriteConflictError,
  type ChatWriteReceiveResult
} from "../chat/store.js"
import { JsonObjectSchema } from "../json.js"
import { RUN_DELIVERY_KIND } from "../deliveries/model.js"
import { TOOL_APPROVAL_KIND } from "./tool-rows.js"
import {
  activeRunStatusList,
  foregroundRunStatusList,
  STORED_RUN_STATUS,
  unresolvedToolStatusList,
  waitingToolStatusList
} from "./status-sets.js"
import {
  admissionAuthority,
  handedPolicy,
  HANDOFF_SENDER,
  handoffSender,
  spawnerRun
} from "./run-authority.js"
import { agentResultPresentation } from "./agent-result-presentation.js"
import { answerQuestionInTransaction } from "./question-settle.js"
import { appendChatEventsBeforeTurn } from "./chat-events.js"
import {
  appendMessagesInTransaction,
  assistantTextStart,
  contextError,
  insertChatKey,
  keyMessageJson,
  loadActiveMessages
} from "./chat-transcript.js"
import { bindHandlerItem } from "./automation-row-reads.js"
import { bindInChatTask } from "./work-items.js"
import { captureRunPolicy, workerScopes } from "./run-policy.js"
import {
  captureScheduledContext,
  continuedContext,
  recordChildAttempt,
  withCausedBelongsTo,
  wokenOccurrence
} from "./run-context.js"
import { chatActivitySql } from "./turns.js"
import { decodeJson, encodeJsonWith } from "./json.js"
import { dropPendingArchive, setCheckpoint } from "./chat-queue.js"
import { feedsActivityTriggers } from "../automations/triggers.js"
import { isWrittenByPerson, StoredMessageEnvelopeSchema } from "../transcript/model.js"
import {
  makeDeferredDecisionInTransaction,
  makeToolApprovalResolveInTransaction
} from "./tool-approval-resolve.js"
import { nextId, type PersistenceDeps } from "./deps.js"
import { readAgentSessionMetadata } from "../../sessions/agent-mode.js"
import { readModelSelection, readRequestedModel, runInheritsChatModel } from "./models.js"
import { runCauses } from "../transcript/run-causes.js"
import { senderOf } from "../transcript/interaction.js"
import { settleTypedHereInTransaction } from "./focus-choices.js"
import { taskOpenSql } from "./task-status-sql.js"
import { taskStepDepth } from "./run-cause.js"
import {
  type AdmissionContext,
  type AdmissionDeps,
  type GateValues,
  transcriptChanged
} from "./chat-admission-gate.js"
import { userChatSql } from "./chat-ownership.js"
import { userContent } from "../transcript/user-content.js"
import { appendQuestionChange, visiblePendingDecisionCards } from "./run-question-read.js"
import { replaceActiveContext, writeError } from "./session-rows.js"

interface TypedReplyOptions {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: SessionLifecycleEvents["Service"]
  readonly chatEvents?: PersistenceDeps["chatEvents"]
  readonly input: TypedInput & { readonly sessionId: string; readonly clientId: string }
  readonly now: string
}

const answerChatTaskQuestionByTypingInTransaction = Effect.fn("Task.answerByTyping")(function* (
  options: TypedReplyOptions
) {
  const { sql, input } = options
  const questionId = (yield* sql<{ readonly question_id: string }>`
      SELECT question.question_id
      FROM space_tasks AS item
      JOIN chat_runs AS run
        ON json_extract(run.metadata_json, '$.run_context.task.item_id') = +item.item_id
        AND json_extract(run.metadata_json, '$.run_context.task.generation') = item.generation
      JOIN run_questions AS question ON question.run_id = run.run_id
      WHERE item.home_session_id = ${input.sessionId} AND item.runs_in = 'chat'
        AND ${taskOpenSql("item")}
        AND question.resolution IS NULL AND question.closed_at IS NULL
        AND question.permission_offer_json IS NULL
        AND NOT EXISTS (SELECT 1 FROM task_contract_proposals WHERE question_id = question.question_id)
      ORDER BY question.created_at DESC, question.question_id DESC LIMIT 1`)[0]?.question_id
  if (questionId === undefined) return
  const content = input.message["content"]
  const text = typeof content === "string" ? content : userContent(content).text
  const said = text.trim().slice(0, 8000).trim()
  yield* answerQuestionInTransaction({
    sql,
    questionId,
    clientId: input.clientId.slice(0, 1024),
    answer: { kind: "text", text: said.length > 0 ? said : "(sent without text)" },
    now: options.now
  })
  yield* appendQuestionChange({ sql, sessionEvents: options.sessionEvents, questionId })
})

interface TypedInput {
  readonly approvalReply?: {
    readonly runId: string
    readonly toolId: string
    readonly askedAt: string
  }
  readonly deliveryId?: string
  readonly automation?: unknown
  readonly modelRole?: string
  readonly announce?: true
  readonly message: { readonly [key: string]: unknown }
}

const isTypedReply = (input: TypedInput): boolean =>
  input.deliveryId === undefined &&
  input.automation === undefined &&
  input.modelRole === undefined &&
  input.announce === undefined &&
  isWrittenByPerson({
    role: String(input.message["role"]),
    question_answer: input.message["question_answer"]
  }) &&
  input.message["from_chat"] === undefined &&
  input.message["sent_from"] === undefined

const settleTypedReply = Effect.fn("Chat.settleTypedReply")(function* (
  options: TypedReplyOptions & { readonly chatEvents: PersistenceDeps["chatEvents"] }
) {
  if (options.input.approvalReply !== undefined) {
    yield* denyApprovalReplyInTransaction(options)
    return
  }
  if (!isTypedReply(options.input)) return
  yield* settleTypedHereInTransaction(options)
  yield* answerChatTaskQuestionByTypingInTransaction(options)
})

const denyApprovalReplyInTransaction = Effect.fn("Chat.denyApprovalReplyInTransaction")(function* (
  options: TypedReplyOptions
) {
  const { sql, input, sessionEvents } = options
  const conflict = (message: string) =>
    new ChatWriteConflictError({ sessionId: input.sessionId, clientId: input.clientId, message })
  const address = input.approvalReply
  if (address === undefined) return
  const card = (yield* sql<{
    readonly source: string
    readonly kind: string
    readonly session_id: string
    readonly action: string
  }>`SELECT source, kind, session_id, action FROM (${visiblePendingDecisionCards(sql, input.sessionId)}) AS card
      WHERE card.run_id = ${address.runId} AND card.tool_call_id = ${address.toolId}`)[0]
  if (
    card === undefined ||
    card.kind !== TOOL_APPROVAL_KIND.approval ||
    !canDenyApprovalByReply(card)
  )
    return yield* conflict("The approval shown in this chat is no longer pending")
  if (
    typeof input.message.content !== "string" ||
    !input.message.content.trim() ||
    !isTypedReply(input)
  )
    return yield* conflict("An approval reply requires the person's typed message")
  const mapConflict = Effect.mapError((cause: { readonly message: string }) =>
    conflict(cause.message)
  )
  if (card.source === DECISION_ROUTE_SOURCE.deferred) {
    yield* makeDeferredDecisionInTransaction({ sql, sessionEvents })({
      runId: address.runId,
      toolCallId: address.toolId,
      askedAt: address.askedAt,
      approved: false,
      result: ""
    }).pipe(mapConflict)
  } else {
    yield* makeToolApprovalResolveInTransaction({ sql, sessionEvents })({
      decision: {
        runId: address.runId,
        toolCallId: address.toolId,
        approved: false,
        feedback: card.session_id === input.sessionId ? null : input.message.content.trim(),
        grantStanding: false,
        grantList: undefined,
        attachFolderToSpace: false,
        edits: null,
        alternative: null,
        askedAt: address.askedAt
      },
      timestamp: options.now,
      approvedFolders: new Map()
    }).pipe(mapConflict)
  }
})

const latestVisibleActivityMs = Effect.fn("SqliteChatWriteStore.latestVisibleActivity")(function* ({
  sql,
  sessionId
}: {
  readonly sql: SqlClient.SqlClient
  readonly sessionId: string
}) {
  const latest = (yield* sql<{ readonly created_at: string }>`
    SELECT activity.created_at FROM (
      SELECT * FROM (
        SELECT message.created_at FROM session_messages AS message
        WHERE message.session_id = ${sessionId}
          AND ${chatActivitySql(sql, sql`message.message_json`)}
        ORDER BY message.seq DESC LIMIT 1
      )
      UNION ALL
      SELECT queued.created_at FROM (
        SELECT receipt.created_at, ${keyMessageJson(sql, "receipt")} AS message_json
        FROM chat_idempotency_keys AS receipt
        WHERE receipt.session_id = ${sessionId} AND receipt.status = 'queued'
      ) AS queued
      WHERE queued.message_json IS NOT NULL
        AND ${chatActivitySql(sql, sql`queued.message_json`)}
    ) AS activity
    ORDER BY julianday(activity.created_at) DESC, activity.created_at DESC LIMIT 1`)[0]
  if (latest === undefined) return null
  const decoded = yield* Schema.decodeUnknownEffect(Schema.DateTimeUtcFromString)(
    latest.created_at
  ).pipe(
    Effect.mapError((cause) =>
      writeError("start", "corrupt", "Prior visible Chat activity has an invalid timestamp", {
        sessionId,
        cause
      })
    )
  )
  return DateTime.toEpochMillis(decoded)
})

const AsideSessionMetadataSchema = Schema.fromJsonString(
  Schema.Struct({ aside: Schema.Struct({ at: Schema.String }) })
)

const isAsideSessionMetadata = (metadata: string | null): boolean =>
  metadata !== null &&
  Option.isSome(Schema.decodeUnknownOption(AsideSessionMetadataSchema)(metadata))

const holdsUnattendedInput = (
  last:
    | {
        readonly status: string
        readonly error_code: string | null
        readonly model_id: string | null
      }
    | undefined,
  modelId: string | null
): boolean =>
  last !== undefined &&
  last.status === STORED_RUN_STATUS.error &&
  isLastingRunError(last.error_code) &&
  last.model_id === modelId

export const admissionMessage = Effect.fn("SqliteChatWriteStore.admissionMessage")(function* (
  input: AdmissionContext & AdmissionDeps & GateValues
) {
  const { valid, conflict, journalCapture, runtime, sql, chatEvents, sessionEvents, rules } = input
  const { now, timestamp, settleDelivery, session, delivery } = input
  yield* settleTypedReply({ sql, sessionEvents, chatEvents, input: valid, now: timestamp })

  const priorActivityMs =
    valid.message.role === ROLE.interaction
      ? null
      : yield* latestVisibleActivityMs({ sql, sessionId: valid.sessionId })
  const agentResult =
    delivery?.kind === RUN_DELIVERY_KIND.result
      ? yield* agentResultPresentation(sql, valid.sessionId, valid.clientId)
      : undefined
  const acceptedMessage = rules.acceptMessage({
    message:
      agentResult === undefined ? valid.message : { ...valid.message, agent_result: agentResult },
    elapsedMs: priorActivityMs === null ? null : DateTime.toEpochMillis(now) - priorActivityMs
  })
  const messageJson = yield* encodeJsonWith(StoredMessageEnvelopeSchema, acceptedMessage, (cause) =>
    writeError("start", "invalid", "User message cannot be encoded", {
      sessionId: valid.sessionId,
      cause
    })
  )
  const key = {
    sessionId: valid.sessionId,
    clientId: valid.clientId,
    requestHash: valid.requestHash,
    messageId: acceptedMessage.message_id,
    messageJson,
    at: timestamp
  }
  const modelFailure = (cause: { readonly reason: string; readonly message: string }) =>
    writeError(
      "start",
      cause.reason === CHAT_WRITE_FAILURE.storage
        ? CHAT_WRITE_FAILURE.storage
        : CHAT_WRITE_FAILURE.invalid,
      cause.message,
      { sessionId: valid.sessionId, cause }
    )
  const requestedModel = yield* Effect.gen(function* () {
    if (runInheritsChatModel(valid.automationContextMode, session.chat_model)) return undefined
    if (valid.modelId !== undefined)
      return yield* readRequestedModel(sql, runtime, { modelId: valid.modelId })
    if (valid.modelRole !== undefined)
      return yield* readRequestedModel(sql, runtime, { modelRole: valid.modelRole })
    return undefined
  }).pipe(Effect.mapError(modelFailure))
  const questionAnswer = Option.getOrUndefined(
    Schema.decodeUnknownOption(QuestionAnswerSchema)(acceptedMessage.question_answer)
  )
  const interactionSender = senderOf(acceptedMessage)
  if (valid.automation === undefined && isWrittenByPerson(acceptedMessage))
    yield* dropPendingArchive(sql, valid.sessionId)
  const activeRun = (yield* sql<{
    readonly run_id: string
    readonly model_id: string | null
    readonly reasoning_effort: string | null
    readonly service_tier: ElevatedServiceTier | null
    readonly automation_task_id: string | null
  }>`SELECT run_id, model_id, reasoning_effort, service_tier,
      json_extract(metadata_json, '$.automation.task_id') AS automation_task_id
    FROM chat_runs
    WHERE session_id = ${valid.sessionId} AND status IN ${foregroundRunStatusList}
    ORDER BY updated_at DESC, started_at DESC, run_id DESC LIMIT 1`)[0]
  if (activeRun !== undefined) {
    if (valid.fromQueue === true) return yield* conflict("The Chat is running", "session_busy")
    if (valid.automation !== undefined)
      return yield* conflict("The attached Chat is already running", "session_busy")
    if (
      requestedModel !== undefined &&
      (activeRun.model_id !== requestedModel.modelId ||
        activeRun.reasoning_effort !== requestedModel.reasoningEffort ||
        activeRun.service_tier !== requestedModel.serviceTier)
    ) {
      return yield* conflict("The active Chat run uses a different model than the requested role")
    }
    if (valid.continuesTask !== undefined)
      return yield* conflict("The Task continues when the current Chat turn ends", "session_busy")
    if (delivery?.kind === RUN_DELIVERY_KIND.answer && delivery.runIds[0] !== activeRun.run_id)
      return yield* conflict("Arrival waits for the current Chat turn")
    yield* insertChatKey(sql, { ...key, runId: activeRun.run_id, status: "queued" })
    yield* settleDelivery({ kind: "run", runId: activeRun.run_id })
    if (delivery?.kind !== RUN_DELIVERY_KIND.update && delivery?.questionId) {
      yield* appendQuestionChange({ sql, sessionEvents, questionId: delivery.questionId })
    }
    yield* journalCapture
    return { done: { _tag: "Queued", runId: activeRun.run_id } satisfies ChatWriteReceiveResult }
  }

  const model =
    valid.wake === false
      ? undefined
      : (requestedModel ??
        (yield* readModelSelection(sql, runtime, valid.sessionId).pipe(
          Effect.mapError(modelFailure)
        )))
  const lastEnded =
    model !== undefined &&
    valid.message.role === ROLE.interaction &&
    valid.opensOnboarding !== true &&
    valid.automation === undefined &&
    valid.continuesTask === undefined &&
    delivery?.kind !== RUN_DELIVERY_KIND.answer
      ? (yield* sql<{
          readonly status: string
          readonly error_code: string | null
          readonly model_id: string | null
        }>`SELECT status, error_code, model_id FROM chat_runs
          WHERE session_id = ${valid.sessionId} AND status NOT IN ${activeRunStatusList}
          ORDER BY updated_at DESC, started_at DESC, run_id DESC LIMIT 1`)[0]
      : undefined
  const quietAsideResult =
    (delivery?.kind === RUN_DELIVERY_KIND.result || acceptedMessage.agent_result !== undefined) &&
    isAsideSessionMetadata(session.metadata)
  const held =
    model !== undefined && (holdsUnattendedInput(lastEnded, model.modelId) || quietAsideResult)
  if (model === undefined || held) {
    if (!held) {
      if (interactionSender?.from.source !== INTERACTION_SOURCE.agent) {
        return yield* conflict(
          "Only an agent message may be stored without waking",
          CHAT_CONFLICT_KIND.permanent
        )
      }
      yield* handoffSender(sql, interactionSender, valid.sessionId)
    }
    yield* appendMessagesInTransaction(
      sql,
      valid.sessionId,
      [acceptedMessage],
      timestamp,
      "start",
      acceptedMessage.message_id
    )
    yield* insertChatKey(sql, { ...key, runId: null, status: "accepted" })
    yield* settleDelivery({ kind: "session", sessionId: valid.sessionId })
    yield* chatEvents.appendInTransaction({
      sessionId: valid.sessionId,
      events: [{ event: transcriptChanged }]
    })
    return { done: { _tag: CHAT_WRITE_STORED.stored } satisfies ChatWriteReceiveResult }
  }

  const unresolvedApprovals = yield* sql<{ readonly tool_call_id: string }>`
    SELECT tool_call_id FROM tool_calls
    WHERE session_id = ${valid.sessionId}
      AND status IN ${unresolvedToolStatusList} AND status IN ${waitingToolStatusList} LIMIT 1`
  if (unresolvedApprovals.length > 0)
    return yield* conflict("A tool approval must be resolved before Chat can continue")
  return {
    values: {
      key,
      agentResult,
      acceptedMessage,
      requestedModel,
      questionAnswer,
      interactionSender,
      model
    }
  }
})

export type MessageValues = Extract<
  Effect.Success<ReturnType<typeof admissionMessage>>,
  { readonly values: unknown }
>["values"]

export const admissionStart = Effect.fn("SqliteChatWriteStore.admissionStart")(function* (
  input: AdmissionContext & AdmissionDeps & GateValues & MessageValues
) {
  const { key, valid, conflict, journalCapture, automationRun, approvalMode, runMetadata } = input
  const { sql, chatEvents, sessionEvents, rules, automationTokenLimit, now, timestamp } = input
  const { settleDelivery, session, scheduling, arrivalConflict, delivery, agentResult } = input
  const { acceptedMessage, requestedModel, questionAnswer, interactionSender, model } = input
  const invalid = (cause: { readonly message: string }) =>
    writeError("start", "invalid", cause.message, { sessionId: valid.sessionId, cause })
  const runId = yield* nextId
  if (requestedModel === undefined && session.chat_model === null && model.modelId !== null) {
    yield* sql`UPDATE sessions SET chat_model = ${model.modelId}
      WHERE session_id = ${valid.sessionId} AND chat_model IS NULL`
  }
  if (valid.automationContextMode !== AUTOMATION_CONTEXT_MODE.fresh) {
    yield* appendChatEventsBeforeTurn(sql, { sessionId: valid.sessionId, now })
  }
  const accepted = yield* appendMessagesInTransaction(
    sql,
    valid.sessionId,
    [acceptedMessage],
    timestamp,
    "start",
    acceptedMessage.message_id
  )
  if (valid.automationContextMode === AUTOMATION_CONTEXT_MODE.fresh) {
    yield* replaceActiveContext(sql, valid.sessionId, accepted).pipe(
      Effect.mapError(contextError("start", valid.sessionId))
    )
  }
  const projection =
    valid.automationContextMode === AUTOMATION_CONTEXT_MODE.fresh
      ? accepted
      : yield* loadActiveMessages(sql, valid.sessionId, "start")
  const agent =
    session.session_type === SESSION_TYPE.agent
      ? readAgentSessionMetadata(yield* decodeJson(JsonObjectSchema, session.metadata ?? "{}"))
      : null
  if (session.session_type === SESSION_TYPE.agent && agent === null) {
    return yield* writeError("start", "invalid", "Worker metadata is missing or invalid", {
      sessionId: valid.sessionId
    })
  }
  const previousRun =
    agent !== null && delivery?.kind !== RUN_DELIVERY_KIND.answer
      ? (yield* sql<{ readonly run_id: string; readonly context: string }>`
          SELECT run_id, json_extract(metadata_json, '$.run_context') AS context FROM chat_runs
          WHERE session_id = ${valid.sessionId} ORDER BY started_at DESC, run_id DESC LIMIT 1`)[0]
      : undefined
  const occurrence =
    valid.automation ??
    (delivery?.kind === RUN_DELIVERY_KIND.result && agent === null
      ? yield* wokenOccurrence({
          sql,
          sessionId: valid.sessionId,
          sourceRunId: delivery.runIds[0],
          now: timestamp
        }).pipe(Effect.mapError(arrivalConflict))
      : undefined)
  const answeredByUser =
    delivery?.kind === RUN_DELIVERY_KIND.answer && delivery.timeout !== true && agent === null
  const sender =
    occurrence === undefined && delivery === undefined
      ? yield* handoffSender(sql, interactionSender, valid.sessionId)
      : undefined
  const handed =
    sender?.kind === HANDOFF_SENDER.delegation &&
    sender.tool === AGENT_MESSAGE_TOOL &&
    agent !== null
      ? undefined
      : sender
  const chatOrigin = {
    kind: "chat",
    session_id: valid.sessionId,
    turn_id: acceptedMessage.message_id
  } as const
  let runContext: RunContext
  if (sender?.kind === HANDOFF_SENDER.continuation) runContext = sender.context
  else if (answeredByUser) runContext = { origin: chatOrigin, task: delivery.context.task }
  else if (delivery?.kind === RUN_DELIVERY_KIND.answer) runContext = delivery.context
  else if (valid.continuesTask !== undefined) {
    const depth = yield* taskStepDepth(sql, valid.continuesTask)
    runContext = {
      origin: depth === 0 ? chatOrigin : { ...chatOrigin, chain_depth: depth },
      task: yield* bindInChatTask(sql, {
        itemId: valid.continuesTask.itemId,
        sessionId: valid.sessionId
      }).pipe(Effect.mapError((cause) => conflict(cause.message, "task_idle")))
    }
  } else if (previousRun) {
    runContext = yield* continuedContext(sql, previousRun.context).pipe(
      Effect.mapError(arrivalConflict)
    )
  } else if (occurrence === undefined) {
    runContext = { origin: chatOrigin, task: null }
  } else {
    runContext = yield* captureScheduledContext({
      sql,
      automationId: occurrence.automationId,
      attemptId: occurrence.attemptId
    }).pipe(Effect.mapError(invalid))
  }
  runContext = yield* withCausedBelongsTo(sql, runContext, {
    sessionId: valid.sessionId,
    causingRunId: delivery?.kind === RUN_DELIVERY_KIND.update ? undefined : delivery?.runIds[0],
    sender: interactionSender
  }).pipe(Effect.mapError(arrivalConflict))
  const scheduledPreviousRuns =
    occurrence === undefined
      ? []
      : yield* sql<{ readonly run_id: string }>`SELECT run_id FROM chat_runs
          WHERE session_id = ${valid.sessionId}
            AND json_extract(metadata_json, '$.run_context.origin') = ${JSON.stringify(runContext.origin)}
          ORDER BY started_at DESC, run_id DESC LIMIT 1`
  const previousRunId =
    delivery?.kind === RUN_DELIVERY_KIND.answer && !answeredByUser
      ? delivery.runIds[0]
      : (previousRun?.run_id ?? scheduledPreviousRuns[0]?.run_id)
  const ownPolicy =
    sender?.kind === HANDOFF_SENDER.continuation
      ? sender.policy
      : yield* captureRunPolicy(sql, {
          runId,
          sessionId: valid.sessionId,
          spaceId: session.space_id,
          mode:
            occurrence !== undefined ||
            agent !== null ||
            sender?.kind === HANDOFF_SENDER.delegation ||
            (delivery?.kind === RUN_DELIVERY_KIND.answer &&
              runContext.origin.kind !== RUN_ORIGIN.chat)
              ? "worker"
              : "inline",
          approvalMode,
          ...(occurrence === undefined
            ? {}
            : {
                automationId: occurrence.automationId,
                automationAttemptId: occurrence.attemptId,
                automationCapabilities: rules.automationCapabilities(
                  AutomationId.make(occurrence.automationId)
                ),
                ...(automationTokenLimit === undefined ? {} : { automationTokenLimit })
              }),
          previousRunId,
          sharesRunId: agent === null ? previousRunId : yield* spawnerRun(sql, valid.sessionId),
          taskItemId: runContext.task?.item_id,
          ...(agent === null ? {} : { workerScope: workerScopes[agent.mode] })
        }).pipe(Effect.mapError(invalid))
  const runPolicy = handedPolicy(ownPolicy, handed)
  if (valid.message.role !== ROLE.interaction && valid.automation === undefined && agent === null) {
    yield* sql`UPDATE sessions SET metadata = json_set(COALESCE(metadata, '{}'), '$.approval_mode', ${approvalMode})
      WHERE session_id = ${valid.sessionId} AND ${userChatSql()}
        AND json_type(metadata, '$.approval_mode') IS NULL`
  }
  const authority = yield* admissionAuthority(sql, {
    sessionId: valid.sessionId,
    chatAutomationId: session.origin_automation_id,
    context: runContext,
    policy: runPolicy,
    agent,
    ...(handed === undefined ? {} : { source: { kind: handed.kind, runId: handed.runId } })
  })
  yield* sql`
    INSERT INTO chat_runs (
      run_id, session_id, status, started_at, updated_at, metadata_json, client_id,
      assistant_message_id, model_id, reasoning_effort, service_tier, authority_json
    ) VALUES (
      ${runId}, ${valid.sessionId}, 'running', ${timestamp}, ${timestamp},
      json_set(${runMetadata}, '$.run_context', json(${JSON.stringify(runContext)}), '$.run_policy', json(${JSON.stringify(runPolicy)})),
      ${valid.clientId}, ${valid.assistantMessageId}, ${model.modelId}, ${model.reasoningEffort},
      ${model.serviceTier}, ${JSON.stringify(authority)})`
  yield* insertChatKey(sql, { ...key, runId, status: "running" })

  if (valid.automation !== undefined) {
    if (valid.automationLease !== undefined) {
      if (valid.automationPrompt === undefined)
        return yield* writeError("start", "invalid", "Handler input requires its captured prompt")
      yield* bindHandlerItem(sql, {
        lease: valid.automationLease,
        ...(valid.handlerItem === undefined ? {} : { item: valid.handlerItem }),
        runId,
        sessionId: valid.sessionId,
        clientId: valid.clientId,
        name: valid.automation.name,
        prompt: valid.automationPrompt,
        itemPrompt: rules.handlerItemPrompt
      }).pipe(Effect.mapError(invalid))
    }
    yield* sql`UPDATE automation_runs
      SET chat_run_id = ${runId}, chat_session_id = ${valid.sessionId}
      WHERE id = ${valid.automation.attemptId} AND chat_run_id IS NULL`
  }

  yield* settleDelivery({ kind: "run", runId })
  if (
    agent !== null ||
    (delivery?.kind === RUN_DELIVERY_KIND.answer && runContext.origin.kind !== RUN_ORIGIN.chat)
  ) {
    yield* recordChildAttempt({
      sql,
      runId,
      sessionId: valid.sessionId,
      context: runContext,
      now: timestamp
    })
  }

  const userHasImages =
    acceptedMessage.role === ROLE.user && userContent(acceptedMessage.content).images.length > 0
  const committed = yield* chatEvents.appendInTransaction({
    sessionId: valid.sessionId,
    events: [
      {
        event: {
          type: "RUN_STARTED",
          run_id: runId,
          session_id: valid.sessionId,
          turn_id: acceptedMessage.message_id,
          causes: runCauses({
            userMessage:
              acceptedMessage.role === ROLE.user && questionAnswer === undefined && !userHasImages
                ? acceptedMessage
                : undefined,
            questionAnswer,
            agentResult,
            sender: interactionSender,
            content: acceptedMessage.content,
            update: delivery?.kind === RUN_DELIVERY_KIND.update ? delivery.update : undefined,
            automation: automationRun
          })
        } satisfies ChatProjectionEvent,
        runId
      },
      { event: assistantTextStart(valid.assistantMessageId), runId },
      ...(valid.announce === true ||
      userHasImages ||
      delivery?.kind === RUN_DELIVERY_KIND.connection ||
      (interactionSender?.kind === INTERACTION_KIND.message &&
        interactionSender.from.source === INTERACTION_SOURCE.agent)
        ? [{ event: transcriptChanged, runId }]
        : [])
    ]
  })
  yield* setCheckpoint(sql, chatEvents, valid.sessionId, runId, committed.headSequence, "start")
  yield* sessionEvents.appendInTransaction("session_activity", valid.sessionId)
  if (
    valid.automation === undefined &&
    valid.deliveryId === undefined &&
    agent === null &&
    valid.message.role !== ROLE.interaction &&
    feedsActivityTriggers({
      sessionType: session.session_type,
      originAutomationId: session.origin_automation_id
    })
  ) {
    yield* sessionEvents.appendEventInTransaction({
      type: "chat_input_committed",
      chat_session_id: valid.sessionId,
      run_id: runId
    })
  }
  if (delivery?.kind !== RUN_DELIVERY_KIND.update && delivery?.questionId) {
    yield* appendQuestionChange({ sql, sessionEvents, questionId: delivery.questionId })
  }
  yield* journalCapture
  return {
    _tag: "Started",
    runId,
    model: model.modelId,
    reasoningEffort: model.reasoningEffort,
    serviceTier: model.serviceTier,
    approvalMode,
    outputSchema: valid.outputSchema ?? null,
    automation: valid.automation ?? null,
    automationContextMode: valid.automationContextMode ?? null,
    turnId: valid.message.message_id,
    activeMessages: projection,
    committed,
    scheduling
  } satisfies ChatWriteReceiveResult
})
