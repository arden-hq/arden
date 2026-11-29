import { RecordedHistoryPageSchema } from "@arden-hq/protocol/effect/history"
import {
  OwnerPresenceInputSchema,
  OwnerPresenceReceiptSchema,
  ResolveRunQuestionInputSchema,
  RunQuestionListQuerySchema,
  RunQuestionListSchema,
  RunQuestionSchema,
  WorkerAttemptPageSchema,
  runQuestionListOptions,
  WorkerAttemptPageQuerySchema,
  workerAttemptPageOptions
} from "@arden-hq/protocol/effect/runs"
import {
  AcknowledgeTaskResultInputSchema,
  CreateChatTaskInputSchema,
  CreateLooseTaskInputSchema,
  CreateSpaceTaskAttachmentInputSchema,
  CreateSpaceTaskCommentInputSchema,
  MoveTaskToChatInputSchema,
  NewTaskInputSchema,
  SpaceTaskAttachmentSchema,
  SpaceTaskCommentSchema,
  SpaceTaskSchema,
  SpaceWorkPageQuerySchema,
  SpaceWorkPageSchema,
  StopSpaceTaskInputSchema,
  StopSpaceTaskResponseSchema,
  UpdateSpaceTaskRequestSchema,
  WorkOkResponseSchema
} from "@arden-hq/protocol/effect/spaces/work"
import {
  LOOSE_TASK_HOME,
  TASK_STATUS,
  WORK_PAGE_SCOPE,
  WORK_PAGE_START,
  type SpaceWorkPageOptions,
  type WorkPageScope,
  type WorkPageStart
} from "@arden-hq/protocol/spaces/work"
import { Effect, Schema } from "effect"
import { HttpServerResponse } from "effect/unstable/http"
import { ChatMessage } from "../../chat/message.js"
import type { ChatMessageShape } from "../../chat/message-shape.js"
import { RecordedHistoryHttpQuerySchema } from "../../persistence/history.js"
import { OwnerPresenceStore } from "../../persistence/presence/store.js"
import {
  storedResolveInput,
  wireRunQuestion,
  wireRunQuestionList
} from "../../persistence/runs/stored-question.js"
import {
  publicAttachment,
  publicComment,
  publicPage,
  publicStop,
  publicTask
} from "../../persistence/work/public.js"
import { WorkStore, type TaskAddress } from "../../persistence/work/store.js"
import { chatTaskDraft, taskDraft } from "../../persistence/work/task-input.js"
import { taskPatchOf } from "../../persistence/work/task-patch.js"
import { StopTaskRecordSchema, WorkPageRecordSchema } from "../../persistence/work/task-record.js"
import { STOPPED_RUN_OUTCOME, stopTaskRuns } from "../../work/stop-task-runs.js"
import { orNotFound } from "../errors.js"
import { defineRoutes, RawResponse } from "../route.js"

const textEncoder = new TextEncoder()

const attachmentDisposition = (name: string): string => {
  const encoded = Array.from(
    textEncoder.encode(name),
    (byte) => `%${byte.toString(16).toUpperCase().padStart(2, "0")}`
  ).join("")
  return `attachment; filename*=UTF-8''${encoded}`
}

const stopTask = Effect.fn("WorkRoutes.stopTask")(function* (options: {
  readonly store: Pick<WorkStore["Service"], "stop" | "activeTaskRuns">
  readonly chat: Pick<ChatMessageShape, "cancel">
  readonly address: TaskAddress
  readonly expectedUpdatedAt: string
}) {
  const task = yield* options.store.stop(options.address, options.expectedUpdatedAt)
  const runs = yield* stopTaskRuns({
    work: options.store,
    chat: options.chat,
    itemId: task.item_id
  })
  let state: "acknowledged" | "finished" | "partial" = "finished"
  if (runs.some((run) => run.outcome === STOPPED_RUN_OUTCOME.failed)) state = "partial"
  else if (runs.some((run) => run.outcome === STOPPED_RUN_OUTCOME.acknowledged))
    state = "acknowledged"
  return { task, authority: "revoked" as const, state, runs }
})

const pageScope = (query: typeof SpaceWorkPageQuerySchema.Type): WorkPageScope => {
  switch (query.scope) {
    case WORK_PAGE_SCOPE.all:
      return { kind: WORK_PAGE_SCOPE.all }
    case WORK_PAGE_SCOPE.space:
      return { kind: WORK_PAGE_SCOPE.space, space_id: query.space_id }
    case WORK_PAGE_SCOPE.chat:
      return { kind: WORK_PAGE_SCOPE.chat, session_id: query.session_id }
    case WORK_PAGE_SCOPE.turn:
      return { kind: WORK_PAGE_SCOPE.turn, session_id: query.session_id, turn_id: query.turn_id }
    case WORK_PAGE_SCOPE.item:
      return { kind: WORK_PAGE_SCOPE.item, item_id: query.item_id }
  }
}

const pageStart = (query: typeof SpaceWorkPageQuerySchema.Type): WorkPageStart => {
  switch (query.start) {
    case WORK_PAGE_START.first:
      return { kind: WORK_PAGE_START.first }
    case WORK_PAGE_START.after:
      return { kind: WORK_PAGE_START.after, cursor: query.cursor }
    case WORK_PAGE_START.with_item:
      return { kind: WORK_PAGE_START.with_item, item_id: query.target_item_id }
  }
}

const pageOptions = (query: typeof SpaceWorkPageQuerySchema.Type): SpaceWorkPageOptions => ({
  scope: pageScope(query),
  start: pageStart(query),
  limit: query.limit
})

const itemIdParam = { itemId: Schema.NonEmptyString }

export const workRoutes = defineRoutes(
  Effect.all({ presence: OwnerPresenceStore, store: WorkStore, chat: ChatMessage }),
  (r) => [
    r.get(
      "/spaces/work/:itemId/history",
      {
        success: RecordedHistoryPageSchema,
        params: itemIdParam,
        query: RecordedHistoryHttpQuerySchema
      },
      ({ params, query }, { store }) => store.history({ id: params.itemId, ...query })
    ),
    r.get(
      "/spaces/work/by-ref/:taskRef",
      { success: SpaceTaskSchema, params: { taskRef: Schema.NonEmptyString } },
      ({ params }, { store }) =>
        store.get({ kind: "ref", taskRef: params.taskRef }).pipe(Effect.map(publicTask))
    ),
    r.post(
      "/owner/presence",
      { success: OwnerPresenceReceiptSchema, payload: OwnerPresenceInputSchema },
      ({ payload }, { presence }) => presence.record(payload).pipe(Effect.as({ ok: true as const }))
    ),
    r.post(
      "/spaces/work/:itemId/chat",
      { success: WorkOkResponseSchema, params: itemIdParam, payload: MoveTaskToChatInputSchema },
      ({ params, payload }, { store }) =>
        store
          .moveToChat({ itemId: params.itemId, sessionId: payload.session_id })
          .pipe(Effect.as({ ok: true as const }))
    ),
    r.post(
      "/spaces/work/:itemId/result-read",
      {
        success: WorkOkResponseSchema,
        params: itemIdParam,
        payload: AcknowledgeTaskResultInputSchema
      },
      ({ params, payload }, { store }) =>
        store
          .acknowledgeResult({ itemId: params.itemId, resultKey: payload.result_key })
          .pipe(Effect.as({ ok: true as const }))
    ),
    r.get(
      "/spaces/work/:itemId/attempts",
      {
        success: WorkerAttemptPageSchema,
        params: itemIdParam,
        query: WorkerAttemptPageQuerySchema
      },
      ({ params, query }, { store }) =>
        store.attempts(params.itemId, workerAttemptPageOptions(query))
    ),
    r.get(
      "/chat/questions",
      { success: RunQuestionListSchema, query: RunQuestionListQuerySchema },
      ({ query }, { store }) =>
        store.questions(runQuestionListOptions(query)).pipe(Effect.map(wireRunQuestionList))
    ),
    r.post(
      "/chat/questions/:questionId/answer",
      {
        success: RunQuestionSchema,
        params: { questionId: Schema.NonEmptyString },
        payload: ResolveRunQuestionInputSchema
      },
      ({ params, payload }, { store }) =>
        store
          .resolveQuestion({ questionId: params.questionId, input: storedResolveInput(payload) })
          .pipe(Effect.map(wireRunQuestion))
    ),
    r.post(
      "/spaces/:spaceId/work",
      {
        success: SpaceTaskSchema,
        params: { spaceId: Schema.NonEmptyString },
        payload: NewTaskInputSchema
      },
      ({ params, payload }, { store }) =>
        store
          .create({ kind: "space", spaceId: params.spaceId }, taskDraft(payload))
          .pipe(Effect.map(publicTask))
    ),
    r.post(
      "/spaces/work",
      { success: SpaceTaskSchema, payload: CreateLooseTaskInputSchema },
      ({ payload }, { store }) =>
        store
          .create(
            payload.home.kind === LOOSE_TASK_HOME.chat
              ? { kind: "chat", sessionId: payload.home.session_id }
              : { kind: "none" },
            taskDraft(payload)
          )
          .pipe(Effect.map(publicTask))
    ),
    r.post(
      "/sessions/:sessionId/chat-task",
      {
        success: SpaceTaskSchema,
        params: { sessionId: Schema.NonEmptyString },
        payload: CreateChatTaskInputSchema
      },
      ({ params, payload }, { store, chat }) =>
        store.createInChat(params.sessionId, chatTaskDraft(payload)).pipe(
          Effect.tap((task) =>
            chat.continueTask({ itemId: task.item_id, sourceId: `start:${task.updated_at}` })
          ),
          Effect.map(publicTask)
        )
    ),
    r.post(
      "/spaces/work/:itemId/comments",
      {
        success: SpaceTaskCommentSchema,
        params: itemIdParam,
        payload: CreateSpaceTaskCommentInputSchema
      },
      ({ params, payload }, { store }) =>
        store
          .comment({ kind: "item", itemId: params.itemId }, payload)
          .pipe(Effect.map(publicComment), Effect.catchTag("TaskDirectionChanged", Effect.die))
    ),
    r.patch(
      "/spaces/work/:itemId",
      { success: SpaceTaskSchema, params: itemIdParam, payload: UpdateSpaceTaskRequestSchema },
      ({ params, payload }, { store, chat }) => {
        const patch = taskPatchOf(payload.changes)
        return store
          .update({ kind: "item", itemId: params.itemId }, payload.expected_updated_at, patch)
          .pipe(
            Effect.tap((task) =>
              patch.status === TASK_STATUS.cancelled || patch.status === TASK_STATUS.done
                ? stopTaskRuns({ work: store, chat, itemId: task.item_id }).pipe(
                    Effect.catch((cause) =>
                      Effect.logWarning("A closed Task's runs were not stopped at once", cause)
                    )
                  )
                : Effect.void
            ),
            Effect.map(publicTask),
            Effect.catchTag("TaskDirectionChanged", Effect.die)
          )
      }
    ),
    r.post(
      "/spaces/work/:itemId/stop",
      {
        success: StopSpaceTaskResponseSchema,
        params: itemIdParam,
        payload: StopSpaceTaskInputSchema
      },
      ({ params, payload }, { store, chat }) =>
        stopTask({
          store,
          chat,
          address: { kind: "item", itemId: params.itemId },
          expectedUpdatedAt: payload.expected_updated_at
        }).pipe(
          Effect.flatMap((response) =>
            Schema.decodeUnknownEffect(StopTaskRecordSchema)(response).pipe(Effect.map(publicStop))
          )
        )
    ),
    r.post(
      "/spaces/work/:itemId/attachments",
      {
        success: SpaceTaskAttachmentSchema,
        params: itemIdParam,
        payload: CreateSpaceTaskAttachmentInputSchema
      },
      ({ params, payload }, { store }) =>
        store
          .createAttachment({ kind: "item", itemId: params.itemId }, payload)
          .pipe(Effect.map(publicAttachment))
    ),
    r.get(
      "/spaces/work/attachments/:attachmentId",
      {
        success: RawResponse,
        params: {
          attachmentId: Schema.FiniteFromString.check(
            Schema.isInt(),
            Schema.isGreaterThanOrEqualTo(1)
          )
        }
      },
      ({ params }, { store }) =>
        store.attachment(params.attachmentId).pipe(
          Effect.flatMap(orNotFound),
          Effect.map((attachment) =>
            HttpServerResponse.uint8Array(attachment.data, {
              headers: {
                "content-type": attachment.metadata.media_type,
                "content-disposition": attachmentDisposition(attachment.metadata.name)
              }
            })
          )
        )
    ),
    r.get(
      "/spaces/work/all",
      { success: SpaceWorkPageSchema, query: SpaceWorkPageQuerySchema },
      ({ query }, { store }) =>
        store
          .page(pageOptions(query))
          .pipe(
            Effect.flatMap((page) =>
              Schema.decodeUnknownEffect(WorkPageRecordSchema)(page).pipe(Effect.map(publicPage))
            )
          )
    )
  ]
)
