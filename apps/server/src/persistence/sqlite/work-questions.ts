import type { SqlClient } from "effect/unstable/sql"
import { DateTime, Effect, Schema } from "effect"
import {
  FOCUS_CHOICE_DECISION,
  type FocusChoiceTarget,
  focusOpenLabel
} from "@arden-hq/protocol/sessions/focus-choices"
import {
  answerWords,
  QUESTION_TEXT,
  RUN_QUESTION_ANSWER,
  RUN_QUESTION_STATUS,
  type RunQuestionListOptions
} from "@arden-hq/protocol/runs"
import { SPACE_TASK_EVENT_TYPE } from "@arden-hq/protocol/spaces/work"
import { sha256Hex } from "@arden-hq/std/hash"

import { SYSTEM_HANDLER } from "../automations/model.js"
import type { ContractProposalRecord } from "../work/contract.js"
import type { PermissionOfferRecord } from "../permissions/offer.js"
import type { SessionLifecycleEvents } from "../sessions/events.js"
import type { Writer } from "./deps.js"
import { DELIVERY_OUTBOX, notifyDeliveryAfterCommit } from "../../runtime/delivery-scheduler.js"
import { RUN_CAPABILITY } from "../../execution/policy.js"
import { STORE_REASON } from "../errors.js"
import { answerQuestionInTransaction, closeQuestionInTransaction } from "./question-settle.js"
import { assertRunTaskAuthority } from "./run-authority.js"
import {
  contractAnswerMisfit,
  isContractProposal,
  recordContractProposalInTransaction
} from "./task-contract.js"
import { decodeJson } from "./json.js"
import {
  journalAskChange,
  makeRunQuestionReader,
  readOpenTaskQuestionIds
} from "./run-question-read.js"
import { makeEnsureSpaceConversation, makeSpaceJobSql } from "./space-jobs.js"
import { matchesRecordedFocusTarget, recordFocusChoiceInTransaction } from "./focus-choices.js"
import { captureMutationVersions } from "./mutation-links.js"
import { offerAnswerMisfit, recordPermissionOfferInTransaction } from "./permission-rules.js"
import { preserveWorkError } from "./work-items.js"
import { runMayActSql } from "./run-liveness.js"
import { stoppedRunSql } from "./status-sets.js"
import {
  storedAnswerSaid,
  type StoredResolveAnswer,
  type StoredResolveInput,
  StoredResolveInputSchema,
  type StoredRunQuestion,
  type StoredRunQuestionContent,
  StoredRunQuestionContentSchema,
  type StoredRunQuestionList
} from "../runs/stored-question.js"
import { taskOpenSql } from "./task-status-sql.js"
import {
  type AddedTaskHistory,
  blockTaskOnYou,
  journalTaskHistory,
  makeWorkEvents,
  unblockTaskWaitingOnYou
} from "./task-next-move.js"
import { type FocusQuestionTargetInput, type WorkStoreError } from "../work/store.js"
import { enqueueRunDelivery, workError } from "./work-records.js"

const holdQuestionTask = Effect.fn("WorkQuestions.holdTask")(function* ({
  sql,
  sessionEvents,
  question,
  now
}: {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: SessionLifecycleEvents["Service"]
  readonly question: StoredRunQuestion
  readonly now: string
}) {
  const binding = question.context.task
  if (!binding) return yield* workError("invalid", "Only a Task question can be kept on hold")
  const [task] = yield* sql<{
    readonly space_id: string | null
    readonly generation: number
    readonly updated_at: string
  }>`SELECT task.space_id, task.generation, task.updated_at FROM space_tasks AS task
    LEFT JOIN spaces AS space ON space.space_id = task.space_id
    WHERE task.item_id = ${binding.item_id} AND task.generation = ${binding.generation}
      AND ${taskOpenSql("task")} AND (task.space_id IS NULL OR space.archived_at IS NULL)`
  if (!task)
    return yield* workError(
      "conflict",
      "This question no longer belongs to the current Task attempt"
    )
  const previous = yield* Schema.decodeUnknownEffect(Schema.DateTimeUtcFromString)(task.updated_at)
  const at =
    now > task.updated_at ? now : DateTime.formatIso(DateTime.add(previous, { milliseconds: 1 }))
  yield* blockTaskOnYou(sql, { where: sql`item_id = ${binding.item_id}`, at, fence: true })
  yield* sql`INSERT INTO space_task_holds (item_id, question_id, task_generation, acknowledged_at)
    VALUES (${binding.item_id}, ${question.question_id}, ${task.generation + 1}, ${now})
    ON CONFLICT(item_id) DO UPDATE SET question_id = excluded.question_id,
      task_generation = excluded.task_generation, acknowledged_at = excluded.acknowledged_at`
  yield* makeSpaceJobSql(sql, sessionEvents).stopTask(binding.item_id)
  yield* sql`UPDATE automation_deliveries SET status = 'discarded',
    payload = json_set(payload, '$.withdrawal', json_object('at', ${now}, 'reason', 'task_changed'))
    WHERE status = 'pending' AND json_extract(payload, '$.kind') = 'answer'
      AND json_extract(payload, '$.context.task.item_id') = ${binding.item_id}`
  yield* journalTaskHistory(
    sql,
    sessionEvents,
    yield* sql<AddedTaskHistory>`INSERT INTO space_task_events (space_id, item_id, run_ref, event_type, summary, created_at)
      VALUES (${task.space_id}, ${binding.item_id}, ${question.run_id}, 'on_hold',
        'Kept on hold. No automatic recheck.', ${at})
      RETURNING event_id, item_id, run_ref`
  )
  return { spaceId: task.space_id, itemId: binding.item_id }
})

const cancelQuestionTask = Effect.fn("WorkQuestions.cancelTask")(function* ({
  sql,
  sessionEvents,
  question,
  now
}: {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: SessionLifecycleEvents["Service"]
  readonly question: StoredRunQuestion
  readonly now: string
}) {
  const binding = question.context.task
  if (!binding) return yield* workError("invalid", "Only a Task question can cancel its Task")
  const [task] = yield* sql<{
    readonly space_id: string | null
    readonly generation: number
    readonly updated_at: string
  }>`SELECT task.space_id, task.generation, task.updated_at FROM space_tasks AS task
    LEFT JOIN spaces AS space ON space.space_id = task.space_id
    WHERE task.item_id = ${binding.item_id} AND task.generation = ${binding.generation}
      AND ${taskOpenSql("task")} AND (task.space_id IS NULL OR space.archived_at IS NULL)`
  if (!task)
    return yield* workError(
      "conflict",
      "This question no longer belongs to the current Task attempt"
    )
  const recordVersions = yield* captureMutationVersions(sql, {
    domain: "task",
    id: binding.item_id,
    identity: undefined
  })
  const previous = yield* Schema.decodeUnknownEffect(Schema.DateTimeUtcFromString)(task.updated_at)
  const at =
    now > task.updated_at ? now : DateTime.formatIso(DateTime.add(previous, { milliseconds: 1 }))
  const otherOpen = yield* readOpenTaskQuestionIds(sql, binding.item_id)
  const [updated] = yield* sql<{ readonly item_id: string }>`UPDATE space_tasks
    SET status = 'cancelled', blocked = 0, waiting_on = NULL, next_attempt_at = NULL,
      completed_at = ${at}, updated_at = ${at}
    WHERE item_id = ${binding.item_id}
      AND updated_at = ${task.updated_at}
      AND generation = ${binding.generation}
    RETURNING item_id`
  if (updated === undefined)
    return yield* workError("conflict", "Work task changed since it was loaded")
  yield* sql`DELETE FROM space_task_holds WHERE item_id = ${binding.item_id}`
  for (const otherId of otherOpen) {
    if (otherId === question.question_id) continue
    yield* sql`UPDATE run_question_timers SET status = 'cancelled'
      WHERE question_id = ${otherId} AND status = 'pending'`
    yield* journalAskChange(sql, sessionEvents, { kind: "question_changed", questionId: otherId })
  }
  yield* makeSpaceJobSql(sql, sessionEvents).stopTask(binding.item_id)
  const { taskEvent } = makeWorkEvents(sql, sessionEvents)
  yield* taskEvent(
    task.space_id,
    binding.item_id,
    SPACE_TASK_EVENT_TYPE.cancelled,
    "Cancelled by user.",
    at,
    undefined,
    "summary",
    undefined
  )
  yield* recordVersions
  return { spaceId: task.space_id, itemId: binding.item_id }
})

const NON_ASKING_HANDLERS = [
  SYSTEM_HANDLER.events,
  SYSTEM_HANDLER.checkIn,
  SYSTEM_HANDLER.postPrep
] as const

const runCannotAskUser = Effect.fn("WorkQuestions.runCannotAskUser")(function* (
  sql: SqlClient.SqlClient,
  runId: string
) {
  const rows = yield* sql`SELECT 1 FROM chat_runs AS run
    LEFT JOIN scheduled_tasks AS auto
      ON auto.task_id = COALESCE(
        json_extract(run.metadata_json, '$.run_policy.automation_id'),
        json_extract(run.metadata_json, '$.automation.task_id')
      )
    WHERE run.run_id = ${runId}
      AND (
        EXISTS (
          SELECT 1 FROM json_each(json_extract(run.metadata_json, '$.run_policy.capabilities')) AS cap
          WHERE cap.value = ${RUN_CAPABILITY.prep}
        )
        OR auto.handler IN ${sql.in(NON_ASKING_HANDLERS)}
      )
    LIMIT 1`
  return rows.length > 0
})

const answerMisfit = (
  content: StoredRunQuestion["content"],
  answer: StoredResolveAnswer
): string | undefined => {
  const offered = (id: string) => content.choices.some((choice) => choice.id === id)
  if (answer.kind === RUN_QUESTION_ANSWER.choice)
    return offered(answer.choice_id) ? undefined : "That choice does not belong to this question"
  if (answer.kind === RUN_QUESTION_ANSWER.choices) {
    if (content.multiple !== true) return "This question takes one choice"
    return answer.choice_ids.every(offered)
      ? undefined
      : "That choice does not belong to this question"
  }
  return undefined
}

const questionAnswerBody = (
  question: Pick<StoredRunQuestion, "question_id" | "content">,
  answer: StoredResolveAnswer
) => {
  if (answer.kind === RUN_QUESTION_ANSWER.dismiss)
    return `<question_answer>${JSON.stringify({
      prompt: question.content.prompt,
      skipped: true,
      instruction:
        "The user skipped this question. Continue without this answer within your existing authority. Do not ask it again or treat skipping as consent or permission."
    })}</question_answer>`
  if (answer.kind === RUN_QUESTION_ANSWER.wait) return undefined
  const said = storedAnswerSaid(question.content.choices, answer)
  if (said === undefined) return undefined
  return `<question_answer>${JSON.stringify({
    prompt: question.content.prompt,
    answer: answerWords(said),
    ...(question.content.multiple === true || answer.kind === RUN_QUESTION_ANSWER.choices
      ? { chosen: said.chosen }
      : {}),
    ...(said.typed.kind === QUESTION_TEXT.given ? { own_answer: said.typed.text } : {}),
    instruction: "Continue from this answer within your existing authority."
  })}</question_answer>`
}

const EXPIRE_BATCH = 32

const focusChoices = [
  { id: "continue_here", label: "Continue here" },
  { id: "open_target", label: "Open target" }
] as const

const namedFocusChoices = (target: FocusChoiceTarget) =>
  focusChoices.map((choice) =>
    choice.id === FOCUS_CHOICE_DECISION.openTarget
      ? { ...choice, label: focusOpenLabel(target) }
      : choice
  )

const sameAsked = (recorded: string, asked: StoredRunQuestionContent, focus: boolean) =>
  !focus
    ? Effect.succeed(recorded === JSON.stringify(asked))
    : decodeJson(StoredRunQuestionContentSchema, recorded).pipe(
        Effect.map(
          (prior) => JSON.stringify({ ...prior, choices: focusChoices }) === JSON.stringify(asked)
        )
      )

export interface WorkQuestionSql {
  readonly askQuestion: (options: {
    readonly runId: string
    readonly toolCallId: string
    readonly content: StoredRunQuestionContent
    readonly reuseOpenTaskQuestion?: true
    readonly timeout?: { readonly seconds: number; readonly fallbackChoiceId: string | null }
    readonly focusTarget?: FocusQuestionTargetInput
    readonly permissionOffer?: PermissionOfferRecord
    readonly contractProposal?: ContractProposalRecord
  }) => Effect.Effect<StoredRunQuestion, WorkStoreError>
  readonly resolveQuestion: (options: {
    readonly questionId: string
    readonly input: StoredResolveInput
  }) => Effect.Effect<StoredRunQuestion, WorkStoreError>
  readonly questions: (
    options: RunQuestionListOptions
  ) => Effect.Effect<StoredRunQuestionList, WorkStoreError>
  readonly expireQuestions: () => Effect.Effect<number | undefined, WorkStoreError>
}

export const makeWorkQuestionSql = ({
  writer,
  sessionEvents
}: {
  readonly writer: Writer
  readonly sessionEvents: SessionLifecycleEvents["Service"]
}): WorkQuestionSql => {
  const sql = writer.sql
  const { get, questions } = makeRunQuestionReader(sql)
  const ensureSpaceConversation = makeEnsureSpaceConversation({ writer, sessionEvents })

  const ensureQuestionDestination = Effect.fn("StoredRunQuestion.ensureDestination")(
    function* (runId: string) {
      const [row] = yield* sql<{ readonly space_id: string | null }>`
        SELECT CASE json_extract(run.metadata_json, '$.run_context.origin.kind')
          WHEN 'task' THEN (
            SELECT task.space_id FROM space_tasks AS task
            WHERE task.item_id = json_extract(run.metadata_json, '$.run_context.origin.item_id'))
          WHEN 'space' THEN json_extract(run.metadata_json, '$.run_context.origin.space_id')
          ELSE NULL END AS space_id
        FROM chat_runs AS run WHERE run.run_id = ${runId} AND ${runMayActSql(sql, "run")}`
      if (row?.space_id == null) return
      yield* ensureSpaceConversation(row.space_id).pipe(
        Effect.mapError((cause) =>
          workError(
            cause.reason === STORE_REASON.not_found ? STORE_REASON.invalid : STORE_REASON.storage,
            "Could not prepare the Space question destination",
            cause
          )
        )
      )
    },
    Effect.mapError(preserveWorkError("Could not resolve the question destination"))
  )

  const journalQuestionChange = (questionId: string) =>
    journalAskChange(sql, sessionEvents, { kind: "question_changed", questionId }).pipe(
      Effect.flatMap((appended) =>
        appended
          ? Effect.void
          : Effect.fail(workError("storage", "Could not find the question change owner"))
      )
    )

  return {
    questions,
    askQuestion: Effect.fn(function* (request) {
      const content = yield* Schema.decodeUnknownEffect(StoredRunQuestionContentSchema)(
        request.focusTarget === undefined
          ? request.content
          : { ...request.content, choices: focusChoices },
        { onExcessProperty: "error" }
      ).pipe(Effect.mapError((cause) => workError("invalid", "Invalid Run question", cause)))
      if (
        request.reuseOpenTaskQuestion &&
        (request.timeout !== undefined ||
          request.focusTarget !== undefined ||
          request.permissionOffer !== undefined ||
          request.contractProposal !== undefined)
      )
        return yield* workError(
          "invalid",
          "A Task wait cannot replace a question with a timer, Focus choice, or permission offer"
        )
      yield* ensureQuestionDestination(request.runId)
      const questionId = `question:${sha256Hex(JSON.stringify([request.runId, request.toolCallId]))}`
      const instant = yield* DateTime.now
      const now = DateTime.formatIso(instant)
      const timeout =
        request.timeout === undefined
          ? undefined
          : yield* Schema.decodeUnknownEffect(
              Schema.Struct({
                seconds: Schema.Int.check(
                  Schema.isGreaterThan(0),
                  Schema.isLessThanOrEqualTo(2147483)
                ),
                fallbackChoiceId: Schema.NullOr(Schema.NonEmptyString)
              })
            )(request.timeout).pipe(
              Effect.mapError((cause) => workError("invalid", "Invalid question timer", cause))
            )
      if (
        timeout !== undefined &&
        (request.permissionOffer !== undefined ||
          request.contractProposal !== undefined ||
          request.focusTarget !== undefined)
      )
        return yield* workError("invalid", "A timer requires an ordinary question")
      if (
        timeout !== undefined &&
        timeout.fallbackChoiceId !== null &&
        (content.multiple === true || content.choices[0]?.id !== timeout.fallbackChoiceId)
      )
        return yield* workError(
          "invalid",
          "A choice fallback timer requires an ordinary single-choice question and its first choice as fallback"
        )
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const [prior] = yield* sql<{
              readonly content: string
              readonly target_json: string | null
              readonly seconds: number | null
              readonly fallback_choice_id: string | null
            }>`SELECT question.content,
                json_extract(question.focus_choice_json, '$.target') AS target_json,
                timer.seconds, timer.fallback_choice_id
              FROM run_questions AS question
              LEFT JOIN run_question_timers AS timer ON timer.question_id = question.question_id
              WHERE question.question_id = ${questionId}`
            if (prior) {
              const sameTarget = yield* matchesRecordedFocusTarget(
                prior.target_json,
                request.focusTarget
              )
              const sameContent = yield* sameAsked(
                prior.content,
                content,
                request.focusTarget !== undefined
              )
              if (
                !sameContent ||
                !sameTarget ||
                (prior.seconds ?? undefined) !== timeout?.seconds ||
                (prior.fallback_choice_id ?? null) !== (timeout?.fallbackChoiceId ?? null)
              )
                return yield* workError(
                  "conflict",
                  "This call already recorded a different question"
                )
              return yield* get(questionId)
            }
            const taskItemId = yield* assertRunTaskAuthority(sql, request.runId)
            if (yield* runCannotAskUser(sql, request.runId))
              return yield* workError(
                "invalid",
                "Background triage and preparation cannot ask the user"
              )
            if (request.reuseOpenTaskQuestion && taskItemId !== undefined) {
              const [open] = yield* readOpenTaskQuestionIds(sql, taskItemId)
              if (open !== undefined) return yield* get(open)
            }
            yield* sql`INSERT INTO run_questions (question_id, run_id, tool_call_id, content, created_at)
              VALUES (${questionId}, ${request.runId}, ${request.toolCallId}, ${JSON.stringify(content)}, ${now})`
            if (timeout !== undefined) {
              const expiresAt = DateTime.formatIso(
                DateTime.add(instant, { seconds: timeout.seconds })
              )
              yield* sql`INSERT INTO run_question_timers (question_id, expires_at, seconds, fallback_choice_id)
                VALUES (${questionId}, ${expiresAt}, ${timeout.seconds}, ${timeout.fallbackChoiceId})`
              yield* notifyDeliveryAfterCommit(DELIVERY_OUTBOX.revokedRuns)
            }
            if (request.permissionOffer !== undefined)
              yield* recordPermissionOfferInTransaction({
                sql,
                questionId,
                runId: request.runId,
                offer: request.permissionOffer
              })
            if (request.contractProposal !== undefined)
              yield* recordContractProposalInTransaction({
                sql,
                questionId,
                runId: request.runId,
                proposal: request.contractProposal,
                now
              })
            const focusChoice =
              request.focusTarget === undefined
                ? null
                : yield* recordFocusChoiceInTransaction({
                    sql,
                    sessionEvents,
                    questionId,
                    runId: request.runId,
                    target: request.focusTarget,
                    now
                  })
            if (focusChoice !== null)
              yield* sql`UPDATE run_questions SET content = ${JSON.stringify({
                ...content,
                choices: namedFocusChoices(focusChoice.target)
              })} WHERE question_id = ${questionId}`
            yield* journalQuestionChange(questionId)
            const question = yield* get(questionId)
            if (question.status !== RUN_QUESTION_STATUS.open)
              return yield* workError(
                "conflict",
                "This Task attempt no longer has authority to ask"
              )
            return question
          })
        )
        .pipe(Effect.mapError(preserveWorkError("Could not record Run question")))
    }),
    resolveQuestion: Effect.fn(function* (request) {
      const input = yield* Schema.decodeUnknownEffect(StoredResolveInputSchema)(request.input, {
        onExcessProperty: "error"
      }).pipe(Effect.mapError((cause) => workError("invalid", "Invalid question answer", cause)))
      const now = DateTime.formatIso(yield* DateTime.now)
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const question = yield* get(request.questionId)
            if (question.focus_choice !== null)
              return yield* workError(
                "invalid",
                "Focus questions must be resolved through their Focus choice"
              )
            if (question.resolution) {
              if (
                question.resolution.client_id === input.client_id &&
                JSON.stringify(question.resolution.answer) === JSON.stringify(input.answer)
              )
                return question
              return yield* workError("conflict", "This question already has an answer")
            }
            if (question.status !== RUN_QUESTION_STATUS.open)
              return yield* workError("conflict", "This question is no longer actionable")
            const answer = input.answer
            if (answer.kind === RUN_QUESTION_ANSWER.wait) {
              if (question.timer === undefined || question.permission_offer !== null)
                return yield* workError("invalid", "This question has no timer to stop")
              yield* sql`UPDATE run_question_timers SET status = 'cancelled' WHERE question_id = ${request.questionId} AND status = 'pending'`
              yield* journalQuestionChange(request.questionId)
              return yield* get(request.questionId)
            }
            const proposal = yield* isContractProposal(sql, request.questionId)
            let misfit: string | undefined
            if (question.permission_offer !== null) misfit = offerAnswerMisfit(answer)
            else if (proposal)
              misfit = contractAnswerMisfit(answer) ?? answerMisfit(question.content, answer)
            else misfit = answerMisfit(question.content, answer)
            if (misfit !== undefined) return yield* workError("invalid", misfit)
            const body = questionAnswerBody(question, answer)
            yield* answerQuestionInTransaction({
              sql,
              questionId: request.questionId,
              clientId: input.client_id,
              answer,
              now
            })
            yield* sql`UPDATE automation_deliveries
              SET status = 'discarded',
                  payload = json_set(payload, '$.withdrawal', json_object('at', ${now}, 'reason', 'answered'))
              WHERE status = 'pending'
                AND json_extract(payload, '$.kind') = 'answer'
                AND json_extract(payload, '$.questionId') = ${question.question_id}
                AND COALESCE(json_extract(payload, '$.timeout'), 0) = 1`
            if (answer.kind === RUN_QUESTION_ANSWER.hold)
              yield* holdQuestionTask({ sql, sessionEvents, question, now })
            else if (answer.kind === RUN_QUESTION_ANSWER.cancel)
              yield* cancelQuestionTask({ sql, sessionEvents, question, now })
            else if (
              question.context.task !== null &&
              question.permission_offer === null &&
              !proposal
            )
              yield* unblockTaskWaitingOnYou(
                { sql, sessionEvents },
                question.context.task.item_id,
                now,
                "Answer arrived; no longer waiting."
              )
            if (body !== undefined)
              yield* enqueueRunDelivery({
                sql,
                eventId: `question-answer:${question.question_id}`,
                now,
                subject: "Answer to your question",
                body,
                payload: {
                  kind: "answer",
                  sessionId: question.session_id,
                  context: question.context,
                  runIds: [question.run_id],
                  questionId: question.question_id
                }
              })
            yield* journalQuestionChange(request.questionId)
            return yield* get(request.questionId)
          })
        )
        .pipe(Effect.mapError(preserveWorkError("Could not resolve Run question")))
    }),
    expireQuestions: Effect.fn("StoredRunQuestion.expire")(function* () {
      const now = DateTime.formatIso(yield* DateTime.now)
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const due = yield* sql<{ readonly question_id: string; readonly stopped: number }>`
              SELECT timer.question_id, ${stoppedRunSql("run")} AS stopped
              FROM run_question_timers AS timer
              JOIN run_questions AS question ON question.question_id = timer.question_id
              JOIN chat_runs AS run ON run.run_id = question.run_id
              WHERE timer.status = 'pending' AND (timer.expires_at <= ${now} OR ${stoppedRunSql("run")})
              ORDER BY timer.expires_at, timer.question_id LIMIT ${EXPIRE_BATCH}`
            for (const row of due) {
              const question = yield* get(row.question_id)
              const timer = question.timer
              if (timer === undefined) continue
              if (question.status !== RUN_QUESTION_STATUS.open || row.stopped === 1) {
                yield* sql`UPDATE run_question_timers SET status = 'cancelled' WHERE question_id = ${row.question_id}`
                yield* journalQuestionChange(row.question_id)
                continue
              }
              if (question.permission_offer !== null || question.focus_choice !== null)
                return yield* workError("storage", "Timed question has no ordinary fallback")
              if (timer.fallback_choice_id === null) {
                yield* sql`UPDATE run_question_timers SET status = 'elapsed'
                  WHERE question_id = ${row.question_id} AND status = 'pending'`
                yield* enqueueRunDelivery({
                  sql,
                  eventId: `question-timeout:${row.question_id}`,
                  now,
                  subject: "Question timer elapsed",
                  body: `<question_timeout>${JSON.stringify({
                    prompt: question.content.prompt,
                    fallback: null,
                    instruction:
                      "The user has not answered yet. The question card stays open so they can still reply later. Finish all remaining authorized work that does not depend on this answer, and state any assumption clearly so a late reply can override it. Silence grants no approval or permission."
                  })}</question_timeout>`,
                  payload: {
                    kind: "answer",
                    timeout: true,
                    sessionId: question.session_id,
                    context: question.context,
                    runIds: [question.run_id],
                    questionId: question.question_id
                  }
                })
                yield* journalQuestionChange(row.question_id)
                continue
              }
              const fallback = question.content.choices.find(
                (choice) => choice.id === timer.fallback_choice_id
              )
              if (fallback === undefined)
                return yield* workError("storage", "Timed question has no ordinary fallback")
              yield* closeQuestionInTransaction({
                sql,
                questionId: row.question_id,
                timer: "elapsed",
                now
              })
              yield* enqueueRunDelivery({
                sql,
                eventId: `question-timeout:${row.question_id}`,
                now,
                subject: "Question timer elapsed",
                body: `<question_timeout>${JSON.stringify({
                  prompt: question.content.prompt,
                  fallback: fallback.label,
                  instruction:
                    "The user did not answer. Continue with this previously declared fallback within your existing authority. Silence grants no approval or permission."
                })}</question_timeout>`,
                payload: {
                  kind: "answer",
                  timeout: true,
                  sessionId: question.session_id,
                  context: question.context,
                  runIds: [question.run_id],
                  questionId: question.question_id
                }
              })
              yield* journalQuestionChange(row.question_id)
            }
            if (due.length === EXPIRE_BATCH) return Date.parse(now)
            const [next] = yield* sql<{ readonly due: string | null }>`
              SELECT MIN(expires_at) AS due FROM run_question_timers
              WHERE status = 'pending' AND expires_at > ${now}`
            return next?.due == null ? undefined : Date.parse(next.due)
          })
        )
        .pipe(Effect.mapError(preserveWorkError("Could not expire question timers")))
    })
  }
}
