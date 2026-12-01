import { decoderFor, makeEncoder, routeFor, strictEncoderFor } from "../../common/boundary.js"
import { encodeSegment, routeSegment } from "../../common/routes.js"
import { PositiveIntSchema } from "../../common/schema.js"
import { UpdateSpaceTaskRequestSchema, type TaskChange } from "./change-schema.js"
import {
  CreateChatTaskInputSchema,
  CreateLooseTaskInputSchema,
  NewTaskInputSchema
} from "./input-schema.js"
import { SpaceWorkPageOptionsSchema, WORK_PAGE_SCOPE, WORK_PAGE_START } from "./page-schema.js"
import {
  AcknowledgeTaskResultInputSchema,
  CreateSpaceTaskCommentInputSchema,
  MoveTaskToChatInputSchema,
  SpaceTaskAttachmentSchema,
  SpaceTaskCommentSchema,
  SpaceTaskSchema,
  SpaceWorkPageSchema,
  StopSpaceTaskInputSchema,
  StopSpaceTaskResponseSchema,
  WorkOkResponseSchema,
  encodeCreateSpaceTaskAttachmentRequestEffect,
  type CreateSpaceTaskAttachmentInput,
  type SpaceTask
} from "./schema.js"

export * from "./schema.js"
export * from "./input-schema.js"
export * from "./change-schema.js"
export * from "./page-schema.js"
export * from "./words.js"

export const workDecoders = {
  task: decoderFor(SpaceTaskSchema, "Invalid Task response"),
  page: decoderFor(SpaceWorkPageSchema, "Invalid Work page"),
  stop: decoderFor(StopSpaceTaskResponseSchema, "Invalid Task stop response"),
  attachment: decoderFor(SpaceTaskAttachmentSchema, "Invalid Task attachment"),
  comment: decoderFor(SpaceTaskCommentSchema, "Invalid Task comment"),
  ok: decoderFor(WorkOkResponseSchema, "Invalid Work acknowledgement")
} as const

const encodeUpdate = strictEncoderFor(UpdateSpaceTaskRequestSchema, "Invalid update-work request")
const encodeStop = strictEncoderFor(StopSpaceTaskInputSchema, "Invalid Task stop request")

export const workRequests = {
  moveToChat: strictEncoderFor(MoveTaskToChatInputSchema, "Invalid Task move request"),
  resultRead: strictEncoderFor(AcknowledgeTaskResultInputSchema, "Invalid result-read request"),
  create: strictEncoderFor(NewTaskInputSchema, "Invalid create-work request"),
  createLoose: strictEncoderFor(CreateLooseTaskInputSchema, "Invalid create-work request"),
  createChatTask: strictEncoderFor(CreateChatTaskInputSchema, "Invalid chat Task request"),
  comment: strictEncoderFor(CreateSpaceTaskCommentInputSchema, "Invalid work-comment request"),
  attachment: makeEncoder<CreateSpaceTaskAttachmentInput>(
    encodeCreateSpaceTaskAttachmentRequestEffect,
    "Invalid work-attachment request"
  ),
  update: (currentTask: SpaceTask, changes: ReadonlyArray<TaskChange>): string =>
    encodeUpdate({ expected_updated_at: currentTask.updated_at, changes }),
  stop: (currentTask: SpaceTask): string =>
    encodeStop({ expected_updated_at: currentTask.updated_at })
} as const

const itemRoute = (suffix: string, message: string) =>
  routeFor(routeSegment(), (itemId) => `/spaces/work/${encodeSegment(itemId)}${suffix}`, message)

export const workRoutes = {
  taskChat: itemRoute("/chat", "Invalid Task chat route"),
  resultRead: itemRoute("/result-read", "Invalid result-read route"),
  chatTask: routeFor(
    routeSegment(),
    (sessionId) => `/sessions/${encodeSegment(sessionId)}/chat-task`,
    "Invalid chat Task route"
  ),
  page: routeFor(
    SpaceWorkPageOptionsSchema,
    (options) => {
      const query = new URLSearchParams({ scope: options.scope.kind })
      switch (options.scope.kind) {
        case WORK_PAGE_SCOPE.all:
          break
        case WORK_PAGE_SCOPE.space:
          query.set("space_id", options.scope.space_id)
          break
        case WORK_PAGE_SCOPE.chat:
          query.set("session_id", options.scope.session_id)
          break
        case WORK_PAGE_SCOPE.turn:
          query.set("session_id", options.scope.session_id)
          query.set("turn_id", options.scope.turn_id)
          break
        case WORK_PAGE_SCOPE.item:
          query.set("item_id", options.scope.item_id)
          break
      }
      query.set("start", options.start.kind)
      switch (options.start.kind) {
        case WORK_PAGE_START.first:
          break
        case WORK_PAGE_START.after:
          query.set("cursor", options.start.cursor)
          break
        case WORK_PAGE_START.with_item:
          query.set("target_item_id", options.start.item_id)
          break
      }
      query.set("limit", String(options.limit))
      return `/spaces/work/all?${query.toString()}`
    },
    "Invalid Work page route"
  ),
  attachment: routeFor(
    PositiveIntSchema,
    (attachmentId) => `/spaces/work/attachments/${attachmentId}`,
    "Invalid work-attachment route"
  ),
  collection: routeFor(
    routeSegment(),
    (spaceId) => `/spaces/${encodeSegment(spaceId)}/work`,
    "Invalid Space-work route"
  ),
  looseCollection: (): string => "/spaces/work",
  item: itemRoute("", "Invalid work-item route"),
  byRef: routeFor(
    routeSegment(),
    (taskRef) => `/spaces/work/by-ref/${encodeSegment(taskRef)}`,
    "Invalid Task ref route"
  ),
  stop: itemRoute("/stop", "Invalid Task stop route"),
  comment: itemRoute("/comments", "Invalid work-comment route"),
  attachmentUpload: itemRoute("/attachments", "Invalid work-attachment-upload route")
} as const
