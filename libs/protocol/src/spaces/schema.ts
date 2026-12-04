import { Schema } from "effect"
import { IsoDateTimeStringSchema, withExtras } from "../common/schema.js"
import { APPROVAL_MODES } from "../permissions/modes.js"
import { ChatRunningWorkSchema } from "../sessions/schema.js"
import { SpaceSnapshotSchema, SpaceTaskStatusSchema, TaskOwnerSchema } from "./work/schema.js"
export const DEFAULT_TASK_INFERENCE_POLICY = { enabled: true } as const
export const SPACE_PROACTIVITY = {
  notify: "notify",
  prepare: "prepare",
  act: "act"
} as const
export const DEFAULT_SPACE_PROACTIVITY = SPACE_PROACTIVITY.prepare
export const LOCAL_FOLDER_LIMITS = { count: 32, length: 1_000 } as const

export const SPACE_MARK_COLOUR = {
  peach: "peach",
  butter: "butter",
  mint: "mint",
  aqua: "aqua",
  sky: "sky",
  lavender: "lavender",
  orchid: "orchid",
  mono: "mono"
} as const
export const SPACE_MARK_MEDIUM = { pool: "pool", swell: "swell" } as const
export const MARK_COLOUR_CHOICE = { automatic: "automatic", chosen: "chosen" } as const
export const SPACE_MARK = { automatic: "automatic", set: "set" } as const
export const SPACE_KIND = { ordinary: "ordinary", main: "main" } as const
export const SPACE_INSTRUCTIONS = {
  unwritten: "unwritten",
  cleared: "cleared",
  manual: "manual",
  generated: "generated"
} as const
export const SPACE_PAGE = { unbound: "unbound", bound: "bound" } as const
export const SPACE_STATE = { active: "active", archived: "archived" } as const
export const SPACE_INSTRUCTIONS_INPUT = {
  unwritten: "unwritten",
  cleared: "cleared",
  written: "written"
} as const
export const SPACE_CHANGE = {
  name: "name",
  instructions: "instructions",
  mark: "mark",
  inference: "inference",
  proactivity: "proactivity"
} as const
export const SPACE_EXPECTED = { latest: "latest", at: "at" } as const
export const SPACE_UNSEEN = { caught_up: "caught_up", unseen: "unseen" } as const
export const LAST_LINE = { none: "none", line: "line" } as const
export const SESSION_NAME = { untitled: "untitled", named: "named" } as const
export const CHAT_SUMMARY = { unsummarized: "unsummarized", summarized: "summarized" } as const
export const SPACE_CONVERSATION = { unopened: "unopened", opened: "opened" } as const

export const SpaceNameSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(200))
export const SpaceInstructionsTextSchema = Schema.String.check(Schema.isMaxLength(20_000))
export const SpaceApprovalModeSchema = Schema.Literals(APPROVAL_MODES)
export const TaskInferencePolicySchema = Schema.Struct({ enabled: Schema.Boolean })
export const SpaceProactivitySchema = Schema.Literals(Object.values(SPACE_PROACTIVITY))

const unit = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }))

const SpaceMarkColourChoiceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(MARK_COLOUR_CHOICE.automatic) }),
  Schema.Struct({
    kind: Schema.Literal(MARK_COLOUR_CHOICE.chosen),
    colour: Schema.Literals(Object.values(SPACE_MARK_COLOUR))
  })
]).pipe(Schema.toTaggedUnion("kind"))

const SpaceMarkLookSchema = Schema.Struct({
  colour: SpaceMarkColourChoiceSchema,
  medium: Schema.Literals(Object.values(SPACE_MARK_MEDIUM)),
  zoom: unit,
  aberration: unit,
  focus: unit
})

export const SpaceMarkSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SPACE_MARK.automatic) }),
  Schema.Struct({ kind: Schema.Literal(SPACE_MARK.set), look: SpaceMarkLookSchema })
]).pipe(Schema.toTaggedUnion("kind"))

const SpacePageSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SPACE_PAGE.unbound) }),
  Schema.Struct({ kind: Schema.Literal(SPACE_PAGE.bound), path: Schema.String })
]).pipe(Schema.toTaggedUnion("kind"))

export const SpaceKindSchema = Schema.Literals(Object.values(SPACE_KIND))

const SpaceInstructionsSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SPACE_INSTRUCTIONS.unwritten) }),
  Schema.Struct({ kind: Schema.Literal(SPACE_INSTRUCTIONS.cleared) }),
  Schema.Struct({ kind: Schema.Literal(SPACE_INSTRUCTIONS.manual), text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal(SPACE_INSTRUCTIONS.generated), text: Schema.String })
]).pipe(Schema.toTaggedUnion("kind"))

const SpaceStateSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SPACE_STATE.active) }),
  Schema.Struct({
    kind: Schema.Literal(SPACE_STATE.archived),
    archived_at: IsoDateTimeStringSchema
  })
]).pipe(Schema.toTaggedUnion("kind"))

export const SpaceSchema = withExtras({
  inference: TaskInferencePolicySchema,
  proactivity: SpaceProactivitySchema,
  space_id: Schema.NonEmptyString,
  space_ref: Schema.NonEmptyString,
  kind: SpaceKindSchema,
  name: Schema.String,
  instructions: SpaceInstructionsSchema,
  page: SpacePageSchema,
  mark: SpaceMarkSchema,
  created_at: IsoDateTimeStringSchema,
  updated_at: IsoDateTimeStringSchema,
  state: SpaceStateSchema
})

export const SpaceListResponseSchema = withExtras({
  spaces: Schema.Array(SpaceSchema)
})

const SpaceInstructionsInputSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SPACE_INSTRUCTIONS_INPUT.cleared) }),
  Schema.Struct({
    kind: Schema.Literal(SPACE_INSTRUCTIONS_INPUT.written),
    text: SpaceInstructionsTextSchema
  })
])

export const CreateSpaceInputSchema = Schema.Struct({
  name: SpaceNameSchema,
  instructions: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(SPACE_INSTRUCTIONS_INPUT.unwritten) }),
    ...SpaceInstructionsInputSchema.members
  ]).pipe(Schema.toTaggedUnion("kind"))
})

const SpaceExpectedVersionSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SPACE_EXPECTED.latest) }),
  Schema.Struct({ kind: Schema.Literal(SPACE_EXPECTED.at), updated_at: IsoDateTimeStringSchema })
]).pipe(Schema.toTaggedUnion("kind"))

const SpaceChangeSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SPACE_CHANGE.name), name: SpaceNameSchema }),
  Schema.Struct({
    kind: Schema.Literal(SPACE_CHANGE.instructions),
    instructions: SpaceInstructionsInputSchema.pipe(Schema.toTaggedUnion("kind"))
  }),
  Schema.Struct({ kind: Schema.Literal(SPACE_CHANGE.mark), mark: SpaceMarkSchema }),
  Schema.Struct({
    kind: Schema.Literal(SPACE_CHANGE.inference),
    inference: TaskInferencePolicySchema
  }),
  Schema.Struct({
    kind: Schema.Literal(SPACE_CHANGE.proactivity),
    proactivity: SpaceProactivitySchema
  })
]).pipe(Schema.toTaggedUnion("kind"))

export const UpdateSpaceInputSchema = Schema.Struct({
  expected: SpaceExpectedVersionSchema,
  changes: Schema.Array(SpaceChangeSchema).check(
    Schema.makeFilter((changes) =>
      changes.length > 0 ? undefined : "a Space update requires at least one field"
    )
  )
})

export const SpaceArchiveResponseSchema = withExtras({
  status: Schema.Literal(SPACE_STATE.archived),
  space_id: Schema.NonEmptyString
})

export const SpacePermanentDeleteResponseSchema = withExtras({
  status: Schema.Literal("deleted"),
  space_id: Schema.NonEmptyString
})

export const SpaceEndConflictSchema = withExtras({
  detail: Schema.String,
  chats: Schema.Array(Schema.Struct({ name: Schema.String, running: ChatRunningWorkSchema }))
})

const spaceUnseenFields = {
  at: IsoDateTimeStringSchema,
  session_id: Schema.NonEmptyString,
  line: Schema.String
} as const

const SpaceUnseenEntrySchema = withExtras({
  ...spaceUnseenFields,
  space_id: Schema.NonEmptyString,
  space_title: Schema.String
})

const SpaceUnseenStateSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SPACE_UNSEEN.caught_up) }),
  withExtras({ kind: Schema.Literal(SPACE_UNSEEN.unseen), ...spaceUnseenFields })
]).pipe(Schema.toTaggedUnion("kind"))

const LastLineSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(LAST_LINE.none) }),
  Schema.Struct({ kind: Schema.Literal(LAST_LINE.line), text: Schema.String })
]).pipe(Schema.toTaggedUnion("kind"))

const SpaceSummarySchema = withExtras({
  updated_at: IsoDateTimeStringSchema,
  key: Schema.NonEmptyString,
  space_ref: Schema.NonEmptyString,
  kind: SpaceKindSchema,
  title: Schema.String,
  page: SpacePageSchema,
  pinned: Schema.Boolean,
  mark: SpaceMarkSchema,
  unseen: SpaceUnseenStateSchema,
  last_line: LastLineSchema
})

const briefFields = {
  space_id: Schema.NonEmptyString,
  space_title: Schema.String,
  stable_key: Schema.NonEmptyString,
  text: Schema.String,
  updated_at: IsoDateTimeStringSchema
} as const

const SpaceBriefDoneSchema = withExtras({ ...briefFields, completed_at: IsoDateTimeStringSchema })
const SpaceBriefActiveSchema = withExtras({
  ...briefFields,
  status: SpaceTaskStatusSchema,
  owner: TaskOwnerSchema
})

const SpacesBriefSchema = withExtras({
  done: Schema.Array(SpaceBriefDoneSchema),
  in_progress: Schema.Array(SpaceBriefActiveSchema)
})

export const SpacesOverviewSchema = withExtras({
  spaces: Schema.Array(SpaceSummarySchema),
  unseen: Schema.Array(SpaceUnseenEntrySchema),
  brief: SpacesBriefSchema
}).check(
  Schema.makeFilter((overview) => {
    const spaceIds = new Set(overview.spaces.map((space) => space.key))
    if (spaceIds.size !== overview.spaces.length) {
      return { path: ["spaces"], issue: "contains duplicate Space keys" }
    }
    if (!overview.unseen.every((entry) => spaceIds.has(entry.space_id))) {
      return { path: ["unseen"], issue: "references a Space absent from the overview" }
    }
    return undefined
  })
)

const SessionNameSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SESSION_NAME.untitled) }),
  Schema.Struct({ kind: Schema.Literal(SESSION_NAME.named), name: Schema.String })
]).pipe(Schema.toTaggedUnion("kind"))

const ChatSummaryStateSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CHAT_SUMMARY.unsummarized) }),
  Schema.Struct({ kind: Schema.Literal(CHAT_SUMMARY.summarized), text: Schema.String })
]).pipe(Schema.toTaggedUnion("kind"))

const SpaceSessionSchema = Schema.Struct({
  session_id: Schema.String,
  session_ref: Schema.String,
  name: SessionNameSchema,
  last_line: LastLineSchema,
  summary: ChatSummaryStateSchema,
  last_activity: Schema.String
})

const SpaceConversationSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SPACE_CONVERSATION.unopened) }),
  Schema.Struct({ kind: Schema.Literal(SPACE_CONVERSATION.opened), session_id: Schema.String })
]).pipe(Schema.toTaggedUnion("kind"))

export const SpaceDetailSchema = Schema.Struct({
  conversation: SpaceConversationSchema,
  inference: TaskInferencePolicySchema,
  proactivity: SpaceProactivitySchema,
  key: Schema.String,
  space_ref: Schema.String,
  title: Schema.String,
  page: SpacePageSchema,
  instructions: SpaceInstructionsSchema,
  sessions: Schema.Array(SpaceSessionSchema),
  work: SpaceSnapshotSchema
})

export const SpaceConversationResponseSchema = Schema.Struct({ session_id: Schema.String })

export const PinnedSpacesInputSchema = Schema.Struct({
  space_ids: Schema.Array(Schema.NonEmptyString)
})

export type SessionName = typeof SessionNameSchema.Type
export type SpaceSession = typeof SpaceSessionSchema.Type
export type SpaceConversation = typeof SpaceConversationSchema.Type
export type SpaceDetail = typeof SpaceDetailSchema.Type
export type SpaceConversationResponse = typeof SpaceConversationResponseSchema.Type

export type TaskInferencePolicy = typeof TaskInferencePolicySchema.Type
export type SpaceProactivity = typeof SpaceProactivitySchema.Type
export type SpaceMarkColour = (typeof SPACE_MARK_COLOUR)[keyof typeof SPACE_MARK_COLOUR]
export type SpaceMarkMedium = (typeof SPACE_MARK_MEDIUM)[keyof typeof SPACE_MARK_MEDIUM]
export type SpaceMarkColourChoice = typeof SpaceMarkColourChoiceSchema.Type
export type SpaceMarkLook = typeof SpaceMarkLookSchema.Type
export type SpaceMark = typeof SpaceMarkSchema.Type
export type SpaceKind = typeof SpaceKindSchema.Type
export type SpaceInstructions = typeof SpaceInstructionsSchema.Type
export type SpacePage = typeof SpacePageSchema.Type
export type SpaceState = typeof SpaceStateSchema.Type
export type Space = typeof SpaceSchema.Type
export type SpaceListResponse = typeof SpaceListResponseSchema.Type
export type CreateSpaceInput = typeof CreateSpaceInputSchema.Type
export type SpaceChange = typeof SpaceChangeSchema.Type
export type UpdateSpaceInput = typeof UpdateSpaceInputSchema.Type
export type SpaceArchiveResponse = typeof SpaceArchiveResponseSchema.Type
export type SpacePermanentDeleteResponse = typeof SpacePermanentDeleteResponseSchema.Type
export type SpaceEndConflict = typeof SpaceEndConflictSchema.Type
export type LastLine = typeof LastLineSchema.Type
export type SpaceSummary = typeof SpaceSummarySchema.Type
export type SpacesOverview = typeof SpacesOverviewSchema.Type
