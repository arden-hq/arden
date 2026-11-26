import { parseJsonText } from "@arden-hq/protocol/common"
import { ChatForwardedSourceSchema } from "@arden-hq/protocol/effect/chat"
import { ResolveFocusChoiceInputSchema } from "@arden-hq/protocol/effect/sessions/focus-choices"
import {
  FOCUS_CHOICE_DECISION,
  FOCUS_CHOICE_STATUS,
  FOCUS_CHOICE_TARGET,
  type FocusChoice
} from "@arden-hq/protocol/sessions/focus-choices"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { DateTime, Effect, Predicate, Schema } from "effect"
import type { SqlClient, Statement } from "effect/unstable/sql"
import { DELIVERY_OUTBOX, notifyDeliveryAfterCommit } from "../../runtime/delivery-scheduler.js"
import { FocusChoiceStore, FocusChoiceStoreError } from "../focus-choices/store.js"
import {
  RESOLVE_PRECHECK,
  THREAD_LOCATION,
  THREAD_STEP,
  focusChoiceModel,
  type InternalFocusTarget,
  type StoredFocusChoice,
  type ThreadEvent,
  type ThreadQueryRow
} from "../focus-choices/thread-location.js"
import { RunContextSchema } from "../runs/stored-context.js"
import type { SessionLifecycleEvents } from "../sessions/events.js"
import { SessionStoreError } from "../sessions/store.js"
import type { StoredThread } from "../sessions/thread.js"
import { isWrittenByPerson } from "../transcript/model.js"
import { userContent } from "../transcript/user-content.js"
import type { UnitOfWork } from "../unit-of-work.js"
import type { FocusQuestionTargetInput, WorkStoreError } from "../work/store.js"
import { userChatSql } from "./chat-ownership.js"
import { writeError } from "./chat-write-errors.js"
import { nextId, type Writer } from "./deps.js"
import { decodeJson } from "./json.js"
import { messageTurnIdSql } from "./message-turns.js"
import { appendQuestionChange } from "./question-events.js"
import { answerQuestionInTransaction } from "./question-settle.js"
import { runColumns, runDestinationSessionId } from "./run-destination.js"
import { runMayActSql } from "./run-liveness.js"
import { createSessionInTransaction } from "./session-lifecycle.js"
import { enqueueRunDelivery } from "./work-delivery-routing.js"
import { workError } from "./work-records.js"

interface RawFocusChoiceRow {
  readonly question_id: string
  readonly focus_choice_json: string
  readonly result_session_ref: string | null
}

interface LoadedFocusChoice {
  readonly question_id: string
  readonly choice: StoredFocusChoice
  readonly result_session_ref: string | null
}

interface FocusTx {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: SessionLifecycleEvents["Service"]
  readonly now: string
}

const CORRUPT_CHOICE = "Stored Focus choice is corrupt"

const failure = (
  reason: FocusChoiceStoreError["reason"],
  message: string,
  cause?: unknown
): FocusChoiceStoreError =>
  new FocusChoiceStoreError({ reason, message, ...(cause === undefined ? {} : { cause }) })

const mapStoreError = (message: string) => (cause: unknown) =>
  cause instanceof FocusChoiceStoreError ? cause : failure("storage", message, cause)

const mapWorkStorage = (message: string) => (cause: unknown) => workError("storage", message, cause)

const eligibleTargetSql = (sql: SqlClient.SqlClient) => sql`
  archived_at IS NULL AND session_type = 'chat'
  AND parent_session_id IS NULL AND parent_message_id IS NULL AND origin_automation_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM space_conversations WHERE session_id = sessions.session_id)`

const activeSourceSql = (sql: SqlClient.SqlClient, alias: string) => sql`
  ${sql.literal(alias)}.archived_at IS NULL AND ${userChatSql(alias)}
  AND ${sql.literal(alias)}.parent_session_id IS NULL AND ${sql.literal(alias)}.parent_message_id IS NULL
  AND space.archived_at IS NULL`

const selectChoiceRows = (sql: SqlClient.SqlClient, where: Statement.Fragment) =>
  sql<RawFocusChoiceRow>`SELECT q.question_id, q.focus_choice_json, result.public_ref AS result_session_ref
    FROM run_questions AS q
    LEFT JOIN sessions AS result ON result.session_id = json_extract(q.focus_choice_json, '$.result_session_id')
    WHERE q.focus_choice_json IS NOT NULL AND ${where}`

const announceFocusChoice = (
  sessionEvents: SessionLifecycleEvents["Service"],
  questionId: string,
  choice: Pick<StoredFocusChoice, "space_id" | "revision" | "status">
) =>
  sessionEvents.appendEventInTransaction({
    type: "focus_choice_changed",
    space_id: choice.space_id,
    question_id: questionId,
    revision: choice.revision,
    status: choice.status
  })

export const matchesRecordedFocusTarget = (
  stored: string | null,
  requested: FocusQuestionTargetInput | undefined
): Effect.Effect<boolean, WorkStoreError> =>
  stored === null || requested === undefined
    ? Effect.succeed(stored === null && requested === undefined)
    : decodeJson(focusChoiceModel.InternalFocusTargetSchema, stored).pipe(
        Effect.map((target) => focusChoiceModel.sameFocusTarget(target, requested)),
        Effect.mapError(mapWorkStorage("Stored Focus target is corrupt"))
      )

const decodeLoaded = (row: RawFocusChoiceRow) =>
  decodeJson(focusChoiceModel.StoredFocusChoiceSchema, row.focus_choice_json).pipe(
    Effect.map((choice): LoadedFocusChoice => ({
      question_id: row.question_id,
      choice,
      result_session_ref: row.result_session_ref
    })),
    Effect.mapError(mapStoreError(CORRUPT_CHOICE))
  )

const readRow = Effect.fn("FocusChoice.readRow")(function* (
  sql: SqlClient.SqlClient,
  spaceId: string,
  questionId: string
) {
  const rows = yield* selectChoiceRows(
    sql,
    sql`q.question_id = ${questionId} AND json_extract(q.focus_choice_json, '$.space_id') = ${spaceId}`
  )
  return rows[0] === undefined
    ? yield* failure("not_found", "Focus choice not found")
    : yield* decodeLoaded(rows[0])
})

const project = (loaded: LoadedFocusChoice): Effect.Effect<FocusChoice, FocusChoiceStoreError> =>
  focusChoiceModel
    .projectStoredFocusChoice(loaded)
    .pipe(Effect.mapError(mapStoreError(CORRUPT_CHOICE)))

const triggeringMessage = Effect.fn("FocusChoice.triggeringMessage")(function* (
  sql: SqlClient.SqlClient,
  loaded: LoadedFocusChoice
) {
  const rows = yield* sql<{ readonly message_id: string; readonly message_json: string }>`
    SELECT message.message_id, message.message_json
    FROM run_questions AS question
    JOIN chat_runs AS run ON run.run_id = question.run_id
    JOIN session_messages AS message ON message.session_id = ${loaded.choice.source_session_id}
      AND ${messageTurnIdSql(sql, "message")} = json_extract(run.metadata_json, '$.turn_id')
    WHERE question.question_id = ${loaded.question_id}
      AND ((message.role = ${ROLE.user} AND json_type(message.message_json, '$.question_answer') IS NULL)
        OR (message.role = ${ROLE.interaction} AND json_type(message.message_json, '$.forwarded_from') = 'object'))
    ORDER BY message.seq`
  for (const row of rows) {
    const stored: unknown = parseJsonText(row.message_json)
    if (!Predicate.isObject(stored)) continue
    if (
      !isWrittenByPerson({ role: String(stored.role), question_answer: stored.question_answer }) &&
      !Schema.is(ChatForwardedSourceSchema)(stored.forwarded_from)
    )
      continue
    return { messageId: row.message_id, text: userContent(stored.content).text }
  }
  return undefined
})

const resolveTargetSession = Effect.fn("FocusChoice.resolveTargetSession")(function* (
  tx: FocusTx,
  choice: StoredFocusChoice,
  source: { readonly session_id: string; readonly public_ref: string }
) {
  const { sql, sessionEvents, now } = tx
  if (choice.target.kind === FOCUS_CHOICE_TARGET.existing) {
    const target = (yield* sql<{ readonly session_id: string }>`SELECT session_id FROM sessions
      WHERE session_id = ${choice.target.session_id} AND public_ref = ${choice.target.session_ref}
        AND space_id = ${choice.space_id} AND ${eligibleTargetSql(sql)}`)[0]
    return target === undefined
      ? yield* failure("conflict", "The Focus target is no longer available")
      : target.session_id
  }
  const targetSessionId = yield* nextId
  yield* createSessionInTransaction({
    sql,
    sessionEvents,
    sessionId: targetSessionId,
    timestamp: now,
    session: { name: choice.target.name, spaceId: choice.space_id }
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof SessionStoreError
        ? failure(cause.reason, cause.message, cause)
        : failure("storage", "Could not create the Focus target", cause)
    )
  )
  const thread: StoredThread = focusChoiceModel.buildThreadMetadata(source, choice.target)
  yield* sql`UPDATE sessions
    SET metadata = json_set(COALESCE(metadata, '{}'), '$.thread', json(${JSON.stringify(thread)}))
    WHERE session_id = ${targetSessionId}`
  return targetSessionId
})

const applyThreadEventInTransaction = Effect.fn("FocusChoice.applyThreadEvent")(function* (
  options: FocusTx & {
    readonly loaded: LoadedFocusChoice
    readonly event: ThreadEvent
    readonly clientId: string
  }
) {
  const { sql, sessionEvents, loaded, now } = options
  const { choice } = loaded
  const step = focusChoiceModel.nextThreadStep(choice, options.event)
  if (step.kind === THREAD_STEP.refused) return yield* failure("conflict", step.reason)
  if (step.kind === THREAD_STEP.unchanged) return step
  const source = (yield* sql<{ readonly session_id: string; readonly public_ref: string }>`
    SELECT source.session_id, source.public_ref FROM sessions AS source
    JOIN spaces AS space ON space.space_id = source.space_id
    WHERE source.session_id = ${choice.source_session_id} AND source.space_id = ${choice.space_id}
      AND ${activeSourceSql(sql, "source")}`)[0]
  if (source === undefined)
    return yield* failure("conflict", "The source conversation or Space is unavailable")
  const asked = (yield* sql<{ readonly run_id: string; readonly context: string }>`
    SELECT question.run_id, json_extract(run.metadata_json, '$.run_context') AS context
    FROM run_questions AS question JOIN chat_runs AS run ON run.run_id = question.run_id
    WHERE question.question_id = ${loaded.question_id}`)[0]
  if (asked === undefined) return yield* failure("storage", "The thread's question is missing")
  const context = yield* decodeJson(RunContextSchema, asked.context).pipe(
    Effect.mapError(mapStoreError("Focus choice Run context is corrupt"))
  )

  const targetSessionId =
    step.location === THREAD_LOCATION.target && choice.target_session_id === null
      ? yield* resolveTargetSession(options, choice, source)
      : choice.target_session_id
  const owner = step.location === THREAD_LOCATION.target ? targetSessionId : source.session_id
  if (owner === null) return yield* failure("storage", "The thread's target chat is missing")

  const decision =
    step.location === THREAD_LOCATION.target
      ? FOCUS_CHOICE_DECISION.openTarget
      : FOCUS_CHOICE_DECISION.continueHere
  if (choice.status === FOCUS_CHOICE_STATUS.offered)
    yield* answerQuestionInTransaction({
      sql,
      questionId: loaded.question_id,
      clientId: options.clientId,
      answer: { kind: "choice", choice_id: decision },
      now
    })
  const nextChoice = focusChoiceModel.settleStoredFocusChoice({
    choice,
    decision,
    owner,
    targetSessionId,
    clientId: options.clientId,
    transition: step.transition,
    now
  })
  yield* sql`UPDATE run_questions SET focus_choice_json = ${JSON.stringify(nextChoice)}
    WHERE question_id = ${loaded.question_id}`
  yield* announceFocusChoice(sessionEvents, loaded.question_id, nextChoice).pipe(
    Effect.mapError(mapStoreError("Could not announce the Focus choice"))
  )
  yield* notifyDeliveryAfterCommit(DELIVERY_OUTBOX.revokedRuns)
  yield* sql`UPDATE automation_deliveries SET status = 'discarded'
    WHERE status = 'pending' AND json_extract(payload, '$.kind') = 'thread'
      AND json_extract(payload, '$.questionId') = ${loaded.question_id}`
  const deliveryError = (cause: WorkStoreError) => failure("storage", cause.message, cause)
  if (step.effects.forwardToTarget && targetSessionId !== null) {
    const message = yield* triggeringMessage(sql, loaded)
    if (message === undefined)
      return yield* failure("storage", "The message that started the thread is missing")
    yield* enqueueRunDelivery({
      sql,
      ...focusChoiceModel.buildThreadDelivery({
        questionId: loaded.question_id,
        revision: nextChoice.revision,
        now,
        body: message.text,
        sessionId: targetSessionId,
        context,
        runId: asked.run_id,
        sourceSessionId: choice.source_session_id,
        messageId: message.messageId
      })
    }).pipe(Effect.mapError(deliveryError))
  }
  if (step.effects.answerSource) {
    yield* enqueueRunDelivery({
      sql,
      ...focusChoiceModel.buildContinueHereDelivery({
        questionId: loaded.question_id,
        now,
        sessionId: source.session_id,
        context,
        runId: asked.run_id
      })
    }).pipe(Effect.mapError(deliveryError))
  }
  yield* appendQuestionChange({ sql, sessionEvents, questionId: loaded.question_id })
  return step
})

export const settleTypedHereInTransaction = Effect.fn("FocusChoice.settleTypedHere")(
  function* (
    options: FocusTx & {
      readonly input: { readonly sessionId: string; readonly clientId: string }
    }
  ) {
    const { sql } = options
    const waiting = yield* selectChoiceRows(
      sql,
      sql`json_extract(q.focus_choice_json, '$.source_session_id') = ${options.input.sessionId}
        AND json_extract(q.focus_choice_json, '$.status') = 'offered'`
    )
    for (const row of waiting)
      yield* applyThreadEventInTransaction({
        ...options,
        loaded: yield* decodeLoaded(row),
        event: { kind: "typed_here" },
        clientId: options.input.clientId
      })
  },
  Effect.mapError((cause) =>
    writeError("start", "storage", "Could not settle the waiting thread choice", { cause })
  )
)

export const recordFocusChoiceInTransaction = Effect.fn("FocusChoice.recordInTransaction")(
  function* (
    options: FocusTx & {
      readonly questionId: string
      readonly runId: string
      readonly target: FocusQuestionTargetInput
    }
  ): Effect.fn.Return<FocusChoice, WorkStoreError, UnitOfWork> {
    const { sql } = options
    const destination = runDestinationSessionId(sql, runColumns(sql, "run"))
    const source = (yield* sql<{
      readonly source_session_id: string | null
      readonly space_id: string | null
      readonly turn_id: string | null
      readonly context_json: string
    }>`SELECT ${destination} AS source_session_id, owner.space_id,
      json_extract(run.metadata_json, '$.turn_id') AS turn_id,
      json_extract(run.metadata_json, '$.run_context') AS context_json
      FROM chat_runs AS run
      LEFT JOIN sessions AS owner ON owner.session_id = ${destination}
      JOIN spaces AS space ON space.space_id = owner.space_id
      WHERE run.run_id = ${options.runId} AND ${runMayActSql(sql, "run")}
        AND ${activeSourceSql(sql, "owner")}`.pipe(
      Effect.mapError(mapWorkStorage("Could not validate the Focus choice source"))
    ))[0]
    if (!source?.source_session_id || source.space_id === null || source.turn_id === null)
      return yield* workError(
        "invalid",
        "Focus choices require an active conversation in the current Space"
      )
    const context = yield* decodeJson(RunContextSchema, source.context_json).pipe(
      Effect.mapError(mapWorkStorage("Focus choice Run context is corrupt"))
    )
    const resolveExisting = (sessionRef: string) =>
      sql<{
        readonly session_id: string
        readonly public_ref: string
        readonly name: string | null
      }>`
        SELECT session_id, public_ref, name FROM sessions
        WHERE public_ref = ${sessionRef} AND space_id = ${source.space_id}
          AND session_id != ${source.source_session_id} AND ${eligibleTargetSql(sql)}`.pipe(
        Effect.mapError(mapWorkStorage("Could not validate the Focus target")),
        Effect.flatMap((rows) =>
          rows[0] === undefined
            ? workError(
                "invalid",
                "Focus target must be another active ordinary Chat in this Space. A chat on another Space takes a message instead (session_send_message)."
              )
            : Effect.succeed(focusChoiceModel.buildExistingTarget(rows[0]))
        )
      )
    const storedTarget: InternalFocusTarget =
      options.target.kind === FOCUS_CHOICE_TARGET.existing
        ? yield* resolveExisting(options.target.session_ref)
        : focusChoiceModel.buildCreateTarget(options.target, source.turn_id)
    const capturePolicy = yield* Schema.decodeUnknownEffect(focusChoiceModel.CapturePolicySchema)({
      origin: context.origin.kind,
      task_item_id: context.task?.item_id ?? null,
      task_generation: context.task?.generation ?? null
    }).pipe(Effect.mapError(mapWorkStorage("Focus policy capture failed")))
    const stored = focusChoiceModel.initialStoredFocusChoice({
      questionId: options.questionId,
      sourceSessionId: source.source_session_id,
      spaceId: source.space_id,
      target: storedTarget,
      capturePolicy,
      now: options.now
    })
    yield* sql`UPDATE run_questions SET focus_choice_json = ${JSON.stringify(stored)}
      WHERE question_id = ${options.questionId}`.pipe(
      Effect.mapError(mapWorkStorage("Could not record the Focus choice"))
    )
    yield* announceFocusChoice(options.sessionEvents, options.questionId, stored).pipe(
      Effect.mapError(mapWorkStorage("Could not announce the Focus choice"))
    )
    return yield* project({
      question_id: options.questionId,
      choice: stored,
      result_session_ref: null
    }).pipe(Effect.mapError((error) => workError(error.reason, error.message, error)))
  }
)

export const makeFocusChoiceStore = ({
  writer,
  sessionEvents
}: {
  readonly writer: Writer
  readonly sessionEvents: SessionLifecycleEvents["Service"]
}): FocusChoiceStore["Service"] => {
  const sql = writer.sql
  const get: FocusChoiceStore["Service"]["get"] = (spaceId, questionId) =>
    readRow(sql, spaceId, questionId).pipe(
      Effect.flatMap(project),
      Effect.mapError(mapStoreError("Could not read Focus choice"))
    )

  const resolve: FocusChoiceStore["Service"]["resolve"] = Effect.fn("FocusChoice.resolve")(
    function* (spaceId, questionId, request) {
      const input = yield* Schema.decodeUnknownEffect(ResolveFocusChoiceInputSchema)(request, {
        onExcessProperty: "error"
      }).pipe(
        Effect.mapError((cause) => failure("invalid", "Invalid Focus choice decision", cause))
      )
      const now = DateTime.formatIso(yield* DateTime.now)
      return yield* writer.transact(
        Effect.gen(function* () {
          const loaded = yield* readRow(sql, spaceId, questionId)
          const precheck = focusChoiceModel.precheckFocusResolve(loaded.choice, input)
          if (precheck.kind === RESOLVE_PRECHECK.conflict)
            return yield* failure("conflict", precheck.message)
          if (precheck.kind === RESOLVE_PRECHECK.apply)
            yield* applyThreadEventInTransaction({
              sql,
              sessionEvents,
              loaded,
              event: precheck.event,
              clientId: input.client_id,
              now
            })
          const choice = yield* readRow(sql, spaceId, questionId).pipe(Effect.flatMap(project))
          if (choice.status === FOCUS_CHOICE_STATUS.offered || choice.decision !== input.decision)
            return yield* failure("conflict", "This Focus choice was already resolved differently")
          return {
            choice,
            session_ref: choice.result_session_ref,
            created:
              input.decision === FOCUS_CHOICE_DECISION.openTarget &&
              loaded.choice.target.kind === FOCUS_CHOICE_TARGET.create
          }
        })
      )
    },
    Effect.mapError(mapStoreError("Could not resolve Focus choice"))
  )

  const bringBack: FocusChoiceStore["Service"]["bringBack"] = Effect.fn("FocusChoice.bringBack")(
    function* (input) {
      const now = DateTime.formatIso(yield* DateTime.now)
      return yield* writer.transact(
        Effect.gen(function* () {
          const row = (yield* selectChoiceRows(
            sql,
            sql`q.question_id = ${input.threadId}
              AND json_extract(q.focus_choice_json, '$.source_session_id') = ${input.sessionId}`
          ))[0]
          if (row === undefined)
            return yield* failure("not_found", "No thread with that id moved from this chat")
          yield* applyThreadEventInTransaction({
            sql,
            sessionEvents,
            loaded: yield* decodeLoaded(row),
            event: { kind: "bring_back" },
            clientId: input.clientId,
            now
          })
        })
      )
    },
    Effect.mapError(mapStoreError("Could not bring the thread back"))
  )

  const threads: FocusChoiceStore["Service"]["threads"] = (sessionId) =>
    sql<ThreadQueryRow>`SELECT q.question_id, q.focus_choice_json,
      source.public_ref AS source_ref, source.name AS source_name,
      target.public_ref AS target_ref, target.name AS target_name
    FROM run_questions AS q
    JOIN sessions AS source ON source.session_id = json_extract(q.focus_choice_json, '$.source_session_id')
    JOIN sessions AS target ON target.session_id = json_extract(q.focus_choice_json, '$.target_session_id')
    WHERE q.focus_choice_json IS NOT NULL AND json_extract(q.focus_choice_json, '$.status') = 'settled'
      AND json_extract(q.focus_choice_json, '$.transition') IS NOT NULL
      AND (json_extract(q.focus_choice_json, '$.decision') = 'open_target' OR json_extract(q.focus_choice_json, '$.transition') = 'brought_back')
      AND (json_extract(q.focus_choice_json, '$.source_session_id') = ${sessionId} OR json_extract(q.focus_choice_json, '$.target_session_id') = ${sessionId})
    ORDER BY json_extract(q.focus_choice_json, '$.transitioned_at') DESC LIMIT 8`.pipe(
      Effect.flatMap((rows) =>
        Effect.forEach(rows, (row) =>
          decodeJson(focusChoiceModel.StoredFocusChoiceSchema, row.focus_choice_json).pipe(
            Effect.map((choice) => focusChoiceModel.toThreadRecord({ ...row, choice, sessionId }))
          )
        )
      ),
      Effect.mapError(mapStoreError("Could not read thread locations"))
    )

  return FocusChoiceStore.of({ get, resolve, bringBack, threads })
}
