import { Schema } from "effect"
import { ContextBudgetSnapshotSchema } from "../chat/schema.js"
import { ImageDataSchema, ImageMediaTypeSchema } from "../chat/schema-fields.js"
import { QueryBooleanTextSchema, routeSegment } from "../common/routes.js"
import {
  IsoDateTimeStringSchema,
  NonNegativeIntSchema,
  PositiveIntSchema,
  SessionTypeSchema,
  withExtras
} from "../common/schema.js"
import { FIND_QUERY_MAX_LENGTH } from "../views/find-text.js"
import {
  FirstLineSchema,
  LinkedAutomationSchema,
  ListedSessionSchema,
  ParentMessageSchema,
  SessionChatModelInputSchema,
  SessionChatModelSchema,
  SessionNameInputSchema,
  SessionNameSchema,
  SessionOriginSchema,
  SessionParentSchema,
  SessionSpaceInputSchema,
  SessionSpaceSchema
} from "./state-schema.js"

export * from "./state-schema.js"

export const SESSION_LIST_FILTER = {
  all: "all",
  space: "space",
  children: "children",
  sessions: "sessions",
  ref: "ref"
} as const
export const SESSION_LIST_NEXT = { end: "end", more: "more" } as const
export const SESSION_LIST_PAGE = { first: "first", offset: "offset", after: "after" } as const
export const SESSION_FORK_DISPOSITION = { retained: "retained", disposable: "disposable" } as const
export const SESSION_LIST_SCOPE = { primary: "primary", agent: "agent", all: "all" } as const
export const SESSION_LIST_SORT = { activity: "activity", accessed: "accessed" } as const
export const CAPTURE_LINE = { none: "none", line: "line" } as const
export const BRANCH_REQUEST = { once: "once", keyed: "keyed" } as const
export const RUNNING_WORK = { none: "none", running: "running" } as const
export const SESSION_TARGET = { latest: "latest", session: "session" } as const
export const CLEARED = { none: "none", session: "session" } as const
export const REVERT_TO = { turns: "turns", message: "message" } as const
export const SESSION_EXPORT_FORMAT = {
  archive: "archive",
  markdown: "markdown",
  json: "json",
  jsonl: "jsonl"
} as const
export const CHAT_SEARCH_MATCH = { message: "message", name: "name" } as const
export const SEARCH_PREVIEW = { none: "none", message: "message" } as const
export const SESSION_TRIAGE_ACTION = { dismiss: "dismiss", accept: "accept", undo: "undo" } as const

const TrimmedTextSchema = Schema.Trimmed.check(Schema.isMinLength(1))
const QueryBooleanSchema = Schema.Union([Schema.Boolean, QueryBooleanTextSchema])
const QueryNonNegativeIntSchema = Schema.Union([Schema.Number, Schema.NumberFromString]).check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0)
)
const QueryLimitSchema = QueryNonNegativeIntSchema.check(
  Schema.isBetween({ minimum: 1, maximum: 500 })
)
const SessionListSortSchema = Schema.Literals(Object.values(SESSION_LIST_SORT))
const SessionListScopeSchema = Schema.Literals(Object.values(SESSION_LIST_SCOPE))
const SessionListCursorSchema = Schema.Struct({
  at: IsoDateTimeStringSchema,
  session_id: Schema.NonEmptyString
})
const SessionIdListSchema = Schema.Trimmed.check(Schema.isMinLength(1))

const listFilters = [
  { filter: Schema.Literal(SESSION_LIST_FILTER.all) },
  { filter: Schema.Literal(SESSION_LIST_FILTER.space), space_id: Schema.NonEmptyString },
  {
    filter: Schema.Literal(SESSION_LIST_FILTER.children),
    parent_session_ids: SessionIdListSchema
  },
  { filter: Schema.Literal(SESSION_LIST_FILTER.sessions), session_ids: SessionIdListSchema },
  { filter: Schema.Literal(SESSION_LIST_FILTER.ref), session_ref: Schema.NonEmptyString }
] as const

const listPages = [
  { page: Schema.Literal(SESSION_LIST_PAGE.first) },
  { page: Schema.Literal(SESSION_LIST_PAGE.offset), offset: QueryNonNegativeIntSchema },
  {
    page: Schema.Literal(SESSION_LIST_PAGE.after),
    cursor_at: IsoDateTimeStringSchema,
    cursor_id: Schema.NonEmptyString
  }
] as const

const listQueryFields = {
  scope: SessionListScopeSchema,
  live: QueryBooleanSchema,
  limit: QueryLimitSchema,
  sort: SessionListSortSchema
}

export const SessionListQuerySchema = Schema.Union(
  listFilters.flatMap((filter) =>
    listPages.map((page) => withExtras({ ...listQueryFields, ...filter, ...page }))
  )
)

const SessionListFilterSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SESSION_LIST_FILTER.all) }),
  Schema.Struct({ kind: Schema.Literal(SESSION_LIST_FILTER.space), space_id: routeSegment() }),
  Schema.Struct({
    kind: Schema.Literal(SESSION_LIST_FILTER.children),
    parent_session_ids: Schema.Array(routeSegment()).check(Schema.isMinLength(1))
  }),
  Schema.Struct({
    kind: Schema.Literal(SESSION_LIST_FILTER.sessions),
    session_ids: Schema.Array(routeSegment()).check(Schema.isMinLength(1))
  }),
  Schema.Struct({ kind: Schema.Literal(SESSION_LIST_FILTER.ref), session_ref: routeSegment() })
])

const SessionListPageSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SESSION_LIST_PAGE.first) }),
  Schema.Struct({ kind: Schema.Literal(SESSION_LIST_PAGE.offset), offset: NonNegativeIntSchema }),
  Schema.Struct({
    kind: Schema.Literal(SESSION_LIST_PAGE.after),
    cursor: Schema.Struct({ at: Schema.String, session_id: routeSegment() })
  })
])

export const SessionListOptionsSchema = Schema.Struct({
  scope: SessionListScopeSchema,
  live: Schema.Boolean,
  limit: PositiveIntSchema.check(Schema.isLessThanOrEqualTo(500)),
  sort: SessionListSortSchema,
  filter: SessionListFilterSchema,
  page: SessionListPageSchema
})

export const SessionListResponseSchema = withExtras({
  sessions: Schema.Array(ListedSessionSchema),
  next: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(SESSION_LIST_NEXT.end) }),
    Schema.Struct({ kind: Schema.Literal(SESSION_LIST_NEXT.more), cursor: SessionListCursorSchema })
  ])
})

export const CreateSessionRequestSchema = Schema.Struct({
  name: SessionNameInputSchema,
  space: SessionSpaceInputSchema,
  chat_model: SessionChatModelInputSchema,
  origin: SessionOriginSchema
})

export const HandCaptureRequestSchema = Schema.Struct({
  capture_id: Schema.NonEmptyString.check(Schema.isMaxLength(200)),
  image: Schema.Struct({ media_type: ImageMediaTypeSchema, data: ImageDataSchema }),
  note: Schema.String.check(Schema.isMaxLength(4_000))
})

const CaptureLineSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CAPTURE_LINE.none) }),
  Schema.Struct({ kind: Schema.Literal(CAPTURE_LINE.line), text: Schema.String })
])

export const HandCaptureResponseSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("moved"),
    session_id: Schema.NonEmptyString,
    name: Schema.String,
    line: Schema.String,
    client_id: Schema.NonEmptyString
  }),
  Schema.Struct({
    kind: Schema.Literal("kept"),
    session_id: Schema.NonEmptyString,
    line: CaptureLineSchema
  })
])

export const CreateSessionResponseSchema = withExtras({
  session_id: Schema.NonEmptyString,
  name: SessionNameSchema,
  started_at: IsoDateTimeStringSchema,
  last_activity: IsoDateTimeStringSchema,
  message_count: NonNegativeIntSchema,
  space: SessionSpaceSchema,
  chat_model: SessionChatModelSchema,
  origin: SessionOriginSchema
})

const BranchRequestKeySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(BRANCH_REQUEST.once) }),
  Schema.Struct({
    kind: Schema.Literal(BRANCH_REQUEST.keyed),
    request_id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))
  })
])

export const BranchSessionRequestSchema = Schema.Struct({
  disposition: Schema.Literals(Object.values(SESSION_FORK_DISPOSITION)),
  request: BranchRequestKeySchema,
  share_resources: Schema.Boolean,
  name: SessionNameInputSchema,
  up_to: ParentMessageSchema
})

export const BranchSessionResponseSchema = withExtras({
  session_id: Schema.NonEmptyString,
  name: SessionNameSchema,
  started_at: IsoDateTimeStringSchema,
  last_activity: IsoDateTimeStringSchema,
  space: SessionSpaceSchema
})

export const RenameSessionRequestSchema = Schema.Struct({ name: TrimmedTextSchema })

export const RenameSessionResponseSchema = withExtras({
  session_id: Schema.NonEmptyString,
  name: Schema.String
})

export const UpdateSessionModelRequestSchema = Schema.Struct({
  chat_model: SessionChatModelInputSchema
})

export const UpdateSessionModelResponseSchema = withExtras({
  session_id: Schema.NonEmptyString,
  chat_model: SessionChatModelSchema,
  context_budget: ContextBudgetSnapshotSchema
})

const ArchivedSessionSchema = withExtras({
  session_id: Schema.NonEmptyString,
  public_ref: Schema.String,
  started_at: IsoDateTimeStringSchema,
  last_activity: IsoDateTimeStringSchema,
  name: SessionNameSchema,
  archived_at: IsoDateTimeStringSchema,
  first_line: FirstLineSchema,
  message_count: NonNegativeIntSchema,
  space: SessionSpaceSchema,
  chat_model: SessionChatModelSchema,
  session_type: SessionTypeSchema,
  origin_automation: LinkedAutomationSchema,
  parent: SessionParentSchema
})

export const ArchivedSessionsResponseSchema = withExtras({
  sessions: Schema.Array(ArchivedSessionSchema)
})

const SessionLifecycleStatusSchema = Schema.Literals([
  "archived",
  "restored",
  "continued",
  "deleted"
] as const)

export const SessionLifecycleResponseSchema = withExtras({
  status: SessionLifecycleStatusSchema,
  session_id: Schema.NonEmptyString
})

const RunningCountSchema = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const ChatRunningWorkSchema = withExtras({
  replies: RunningCountSchema,
  agents: RunningCountSchema,
  automations: RunningCountSchema,
  workflows: RunningCountSchema,
  commands: RunningCountSchema
})

const SessionEndRunningSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RUNNING_WORK.none) }),
  Schema.Struct({ kind: Schema.Literal(RUNNING_WORK.running), work: ChatRunningWorkSchema })
])

export const SessionEndConflictSchema = withExtras({
  detail: Schema.String,
  running: SessionEndRunningSchema
})

export const SessionEndQuerySchema = Schema.Struct({ stop: QueryBooleanSchema })

const SessionTargetSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SESSION_TARGET.latest) }),
  Schema.Struct({ kind: Schema.Literal(SESSION_TARGET.session), session_id: Schema.NonEmptyString })
])

export const ClearSessionRequestSchema = Schema.Struct({ target: SessionTargetSchema })

export const ClearSessionResponseSchema = withExtras({
  status: Schema.Literal("cleared"),
  cleared: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(CLEARED.none) }),
    Schema.Struct({ kind: Schema.Literal(CLEARED.session), session_id: Schema.String })
  ])
})

export const RevertSessionRequestSchema = Schema.Struct({
  target: SessionTargetSchema,
  to: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(REVERT_TO.turns), turns: PositiveIntSchema }),
    Schema.Struct({ kind: Schema.Literal(REVERT_TO.message), message_id: Schema.NonEmptyString })
  ])
})

export const RevertSessionResponseSchema = withExtras({
  user_message: Schema.String,
  reverted_count: PositiveIntSchema
})

export const MoveSessionToSpaceRequestSchema = Schema.Struct({ space: SessionSpaceInputSchema })

export const StartOnboardingResponseSchema = withExtras({
  session_id: Schema.NonEmptyString,
  started: Schema.Boolean
})

export const MoveSessionToSpaceResponseSchema = withExtras({
  session_id: Schema.NonEmptyString,
  space: SessionSpaceSchema
})

export const SessionExportFormatSchema = Schema.Literals(Object.values(SESSION_EXPORT_FORMAT))
export const SessionExportQuerySchema = withExtras({ format: SessionExportFormatSchema })

const EXPORT_MEDIA_BY_FORMAT: Readonly<Record<SessionExportFormat, SessionExportMediaType>> = {
  archive: "application/vnd.arden.session+json",
  json: "application/json",
  jsonl: "application/x-ndjson",
  markdown: "text/markdown"
}

const SessionExportMediaTypeSchema = Schema.Literals([
  "application/vnd.arden.session+json",
  "application/json",
  "application/x-ndjson",
  "text/markdown"
] as const)

export const SessionExportResponseSchema = withExtras({
  format: SessionExportFormatSchema,
  filename: Schema.NonEmptyString,
  media_type: SessionExportMediaTypeSchema,
  content: Schema.String,
  warnings: Schema.Array(Schema.String)
}).check(
  Schema.makeFilter((response) =>
    response.media_type === EXPORT_MEDIA_BY_FORMAT[response.format]
      ? undefined
      : "session export format and media type must match"
  )
)

export const FindQueryTextSchema = Schema.Trimmed.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(FIND_QUERY_MAX_LENGTH)
)

export const ChatFindQuerySchema = withExtras({ q: FindQueryTextSchema })

const ChatFindHitSchema = withExtras({
  message_id: Schema.NonEmptyString,
  seq: NonNegativeIntSchema,
  count: PositiveIntSchema
})

export const ChatFindResponseSchema = withExtras({
  hits: Schema.Array(ChatFindHitSchema),
  truncated: Schema.Boolean
})

export const ChatSearchQuerySchema = withExtras({ q: FindQueryTextSchema })

const RangesSchema = Schema.Array(Schema.Tuple([NonNegativeIntSchema, NonNegativeIntSchema]))

const ChatSearchHitSchema = withExtras({
  message_id: Schema.NonEmptyString,
  snippet: Schema.String,
  ranges: RangesSchema,
  created_at: IsoDateTimeStringSchema
})

const chatSearchBase = {
  session_id: Schema.NonEmptyString,
  session_name: SessionNameSchema,
  name_ranges: RangesSchema,
  last_activity: IsoDateTimeStringSchema
}

const ChatSearchPreviewSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SEARCH_PREVIEW.none) }),
  Schema.Struct({ kind: Schema.Literal(SEARCH_PREVIEW.message), hit: ChatSearchHitSchema })
])

const ChatSearchByMessageSchema = withExtras({
  ...chatSearchBase,
  match: Schema.Literal(CHAT_SEARCH_MATCH.message),
  hit: ChatSearchHitSchema
})

const ChatSearchByNameSchema = withExtras({
  ...chatSearchBase,
  match: Schema.Literal(CHAT_SEARCH_MATCH.name),
  preview: ChatSearchPreviewSchema
})

const ChatSearchChatSchema = Schema.Union([ChatSearchByMessageSchema, ChatSearchByNameSchema])

export const ChatSearchResponseSchema = withExtras({
  chats: Schema.Array(ChatSearchChatSchema),
  has_more: Schema.Boolean
})

export const SessionTriageActionRequestSchema = Schema.Struct({
  action: Schema.Literals(Object.values(SESSION_TRIAGE_ACTION))
})

export type SessionListFilter = typeof SessionListFilterSchema.Type
export type SessionListPage = typeof SessionListPageSchema.Type
export type SessionListOptions = typeof SessionListOptionsSchema.Type
export type SessionForkDisposition =
  (typeof SESSION_FORK_DISPOSITION)[keyof typeof SESSION_FORK_DISPOSITION]
export type SessionListScope = typeof SessionListScopeSchema.Type
export type SessionListSort = typeof SessionListSortSchema.Type
export type SessionListCursor = typeof SessionListCursorSchema.Type
export type SessionListResponse = typeof SessionListResponseSchema.Type
export type CreateSessionRequest = typeof CreateSessionRequestSchema.Type
export type HandCaptureRequest = typeof HandCaptureRequestSchema.Type
export type CaptureLine = typeof CaptureLineSchema.Type
export type HandCaptureResponse = typeof HandCaptureResponseSchema.Type
export type CreateSessionResponse = typeof CreateSessionResponseSchema.Type
export type BranchRequestKey = typeof BranchRequestKeySchema.Type
export type BranchSessionRequest = typeof BranchSessionRequestSchema.Type
export type BranchSessionResponse = typeof BranchSessionResponseSchema.Type
export type RenameSessionRequest = typeof RenameSessionRequestSchema.Type
export type RenameSessionResponse = typeof RenameSessionResponseSchema.Type
export type UpdateSessionModelRequest = typeof UpdateSessionModelRequestSchema.Type
export type UpdateSessionModelResponse = typeof UpdateSessionModelResponseSchema.Type
export type ArchivedSession = typeof ArchivedSessionSchema.Type
export type ArchivedSessionsResponse = typeof ArchivedSessionsResponseSchema.Type
export type SessionLifecycleStatus = typeof SessionLifecycleStatusSchema.Type
export type SessionLifecycleResponse = typeof SessionLifecycleResponseSchema.Type
export type ChatRunningWork = typeof ChatRunningWorkSchema.Type
export type SessionEndRunning = typeof SessionEndRunningSchema.Type
export type SessionEndConflict = typeof SessionEndConflictSchema.Type
export type SessionTarget = typeof SessionTargetSchema.Type
export type ClearSessionRequest = typeof ClearSessionRequestSchema.Type
export type ClearSessionResponse = typeof ClearSessionResponseSchema.Type
export type RevertSessionRequest = typeof RevertSessionRequestSchema.Type
export type RevertSessionResponse = typeof RevertSessionResponseSchema.Type
export type MoveSessionToSpaceRequest = typeof MoveSessionToSpaceRequestSchema.Type
export type StartOnboardingResponse = typeof StartOnboardingResponseSchema.Type
export type MoveSessionToSpaceResponse = typeof MoveSessionToSpaceResponseSchema.Type
export type SessionExportFormat = typeof SessionExportFormatSchema.Type
export type SessionExportMediaType = typeof SessionExportMediaTypeSchema.Type
export type SessionExportResponse = typeof SessionExportResponseSchema.Type
export type ChatFindHit = typeof ChatFindHitSchema.Type
export type ChatFindResponse = typeof ChatFindResponseSchema.Type
export type ChatSearchHit = typeof ChatSearchHitSchema.Type
export type ChatSearchPreview = typeof ChatSearchPreviewSchema.Type
export type ChatSearchByMessage = typeof ChatSearchByMessageSchema.Type
export type ChatSearchByName = typeof ChatSearchByNameSchema.Type
export type ChatSearchChat = typeof ChatSearchChatSchema.Type
export type ChatSearchResponse = typeof ChatSearchResponseSchema.Type
export type SessionTriageAction = (typeof SESSION_TRIAGE_ACTION)[keyof typeof SESSION_TRIAGE_ACTION]
export type SessionTriageActionRequest = typeof SessionTriageActionRequestSchema.Type

export const keptCapture = (sessionId: string): HandCaptureResponse => ({
  kind: "kept",
  session_id: sessionId,
  line: { kind: CAPTURE_LINE.none }
})
