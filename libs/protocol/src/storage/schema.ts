import { Effect, Schema } from "effect"
import type { Mapped } from "../common/json.js"
import {
  IsoDateTimeStringSchema,
  NonNegativeIntSchema,
  PositiveIntSchema,
  withExtras
} from "../common/schema.js"

export const STORAGE_LIMIT = { unlimited: "unlimited", limited: "limited" } as const
export const STORAGE_CURRENT_SESSION = { none: "none", session: "session" } as const
export const STORAGE_CLEANUP_ACTION = {
  delete_archived_session: "delete_archived_session",
  delete_inactive_session: "delete_inactive_session"
} as const

const NonEmptyTextSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(4_096))
const SessionIdSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(255))
const MaxSpaceGiBSchema = Schema.Number.check(
  Schema.isGreaterThanOrEqualTo(0.1),
  Schema.isLessThanOrEqualTo(1_000_000)
)
const MaxSpaceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(STORAGE_LIMIT.unlimited) }),
  Schema.Struct({ kind: Schema.Literal(STORAGE_LIMIT.limited), gib: MaxSpaceGiBSchema })
])
const CurrentSessionSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(STORAGE_CURRENT_SESSION.none) }),
  Schema.Struct({
    kind: Schema.Literal(STORAGE_CURRENT_SESSION.session),
    session_id: SessionIdSchema
  })
])
const StoragePlanIdSchema = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))

const StorageCategoryIdSchema = Schema.Literals([
  "chats",
  "channels",
  "agents",
  "knowledge",
  "skills",
  "housekeeping",
  "other"
] as const)

const StorageCategoryResponseSchema = withExtras({
  id: StorageCategoryIdSchema,
  label: NonEmptyTextSchema,
  total_bytes: NonNegativeIntSchema,
  item_count: NonNegativeIntSchema,
  description: Schema.String.check(Schema.isMaxLength(4_096)),
  detail: Schema.String.check(Schema.isMaxLength(4_096))
})

const StorageStatusResponseSchema = withExtras({
  total_bytes: NonNegativeIntSchema,
  budget: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(STORAGE_LIMIT.unlimited) }),
    Schema.Struct({
      kind: Schema.Literal(STORAGE_LIMIT.limited),
      max_bytes: PositiveIntSchema,
      over_budget_bytes: NonNegativeIntSchema
    })
  ]),
  checked_at: IsoDateTimeStringSchema,
  categories: Schema.Array(StorageCategoryResponseSchema)
}).check(
  Schema.makeFilter((status) => {
    const ids = new Set(status.categories.map((category) => category.id))
    if (ids.size !== status.categories.length) {
      return { path: ["categories"], issue: "must not contain duplicate category IDs" }
    }
    const total = status.categories.reduce((sum, category) => sum + category.total_bytes, 0)
    if (total !== status.total_bytes) {
      return { path: ["categories"], issue: "totals must equal total_bytes" }
    }
    const budget = status.budget
    return budget.kind === STORAGE_LIMIT.unlimited ||
      Math.max(0, status.total_bytes - budget.max_bytes) === budget.over_budget_bytes
      ? undefined
      : { path: ["budget"], issue: "must match total_bytes and max_bytes" }
  })
)

export const StorageSettingsResponseSchema = withExtras({
  max_space: MaxSpaceSchema,
  allow_archived_session_deletion: Schema.Boolean,
  allow_inactive_session_deletion: Schema.Boolean,
  inactive_session_days: PositiveIntSchema.check(Schema.isLessThanOrEqualTo(3_650)),
  minimum_current_sessions: PositiveIntSchema.check(Schema.isLessThanOrEqualTo(100_000))
})

export const StorageOverviewResponseSchema = withExtras({
  status: StorageStatusResponseSchema,
  settings: StorageSettingsResponseSchema
})

const StorageCleanupActionResponseSchema = withExtras({
  kind: Schema.Literals(Object.values(STORAGE_CLEANUP_ACTION)),
  resource_id: NonEmptyTextSchema,
  name: NonEmptyTextSchema,
  size_bytes: NonNegativeIntSchema,
  agents: NonNegativeIntSchema,
  side_chats: NonNegativeIntSchema,
  description: Schema.String.check(Schema.isMaxLength(4_096))
})

export const StorageCleanupPlanResponseSchema = withExtras({
  plan_id: StoragePlanIdSchema,
  before_bytes: NonNegativeIntSchema,
  target: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(STORAGE_LIMIT.unlimited) }),
    Schema.Struct({
      kind: Schema.Literal(STORAGE_LIMIT.limited),
      budget_bytes: PositiveIntSchema,
      target_bytes: PositiveIntSchema
    })
  ]),
  estimated_after_bytes: NonNegativeIntSchema,
  estimated_reclaimable_bytes: NonNegativeIntSchema,
  attainable: Schema.Boolean,
  actions: Schema.Array(StorageCleanupActionResponseSchema),
  blockers: Schema.Array(NonEmptyTextSchema),
  created_at: IsoDateTimeStringSchema
}).check(
  Schema.makeFilter((plan) => {
    const ids = new Set(plan.actions.map((action) => `${action.kind}:${action.resource_id}`))
    if (ids.size !== plan.actions.length) {
      return { path: ["actions"], issue: "must not contain duplicate action identities" }
    }
    const total = plan.actions.reduce((sum, action) => sum + action.size_bytes, 0)
    if (total !== plan.estimated_reclaimable_bytes) {
      return { path: ["estimated_reclaimable_bytes"], issue: "must equal the action total" }
    }
    const after = Math.max(0, plan.before_bytes - plan.estimated_reclaimable_bytes)
    if (after !== plan.estimated_after_bytes) {
      return { path: ["estimated_after_bytes"], issue: "must match the action total" }
    }
    const target = plan.target
    if (target.kind === STORAGE_LIMIT.limited && target.target_bytes > target.budget_bytes) {
      return { path: ["target"], issue: "must not exceed budget_bytes" }
    }
    const attainable = target.kind === STORAGE_LIMIT.unlimited || after <= target.target_bytes
    return attainable === plan.attainable
      ? undefined
      : { path: ["attainable"], issue: "must match estimated_after_bytes and budget_bytes" }
  })
)

export const StorageCleanupRunResponseSchema = withExtras({
  plan_id: StoragePlanIdSchema,
  reclaimed_bytes: NonNegativeIntSchema,
  actions_completed: NonNegativeIntSchema,
  overview: StorageOverviewResponseSchema
})

export const StorageSettingsPatchRequestSchema = Schema.Struct({
  max_space: MaxSpaceSchema,
  allow_archived_session_deletion: Schema.Boolean,
  allow_inactive_session_deletion: Schema.Boolean,
  inactive_session_days: PositiveIntSchema.check(Schema.isLessThanOrEqualTo(3_650)),
  minimum_current_sessions: PositiveIntSchema.check(Schema.isLessThanOrEqualTo(100_000))
})

export const StorageCleanupContextRequestSchema = Schema.Struct({
  current_session: CurrentSessionSchema,
  pinned_session_ids: Schema.Array(SessionIdSchema)
}).check(
  Schema.makeFilter((context) => {
    const ids = new Set(context.pinned_session_ids)
    return ids.size === context.pinned_session_ids.length
      ? undefined
      : { path: ["pinned_session_ids"], issue: "must not contain duplicates" }
  })
)
export const StorageCleanupRequestSchema = Schema.Struct({
  plan_id: StoragePlanIdSchema,
  ...StorageCleanupContextRequestSchema.fields
})

export const StorageSettingsPatchInputSchema = Schema.Struct({
  maxSpace: MaxSpaceSchema,
  allowArchivedSessionDeletion: Schema.Boolean,
  allowInactiveSessionDeletion: Schema.Boolean,
  inactiveSessionDays: PositiveIntSchema.check(Schema.isLessThanOrEqualTo(3_650)),
  minimumCurrentSessions: PositiveIntSchema.check(Schema.isLessThanOrEqualTo(100_000))
})

const StorageCurrentSessionInputSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(STORAGE_CURRENT_SESSION.none) }),
  Schema.Struct({
    kind: Schema.Literal(STORAGE_CURRENT_SESSION.session),
    sessionId: SessionIdSchema
  })
])

export const StorageCleanupContextInputSchema = Schema.Struct({
  currentSession: StorageCurrentSessionInputSchema,
  pinnedSessionIds: Schema.Array(SessionIdSchema)
}).check(
  Schema.makeFilter((context) => {
    const ids = new Set(context.pinnedSessionIds)
    return ids.size === context.pinnedSessionIds.length
      ? undefined
      : { path: ["pinnedSessionIds"], issue: "must not contain duplicates" }
  })
)

export const StorageCleanupRunInputSchema = Schema.Struct({
  planId: StoragePlanIdSchema,
  context: StorageCleanupContextInputSchema
})

export type StorageCategoryId = typeof StorageCategoryIdSchema.Type
export type StorageSpaceLimit = typeof MaxSpaceSchema.Type
export type StorageSettings = typeof StorageSettingsPatchInputSchema.Type
export type StorageSettingsPatch = StorageSettings
export type StorageCurrentSession = typeof StorageCurrentSessionInputSchema.Type
export type StorageCleanupContext = typeof StorageCleanupContextInputSchema.Type
export type StorageCleanupActionKind =
  (typeof STORAGE_CLEANUP_ACTION)[keyof typeof STORAGE_CLEANUP_ACTION]

export const DEFAULT_STORAGE_SETTINGS: StorageSettings = Object.freeze({
  maxSpace: { kind: STORAGE_LIMIT.unlimited },
  allowArchivedSessionDeletion: false,
  allowInactiveSessionDeletion: false,
  inactiveSessionDays: 90,
  minimumCurrentSessions: 100
})

type StorageCategoryWire = typeof StorageCategoryResponseSchema.Type
type StorageStatusWire = typeof StorageStatusResponseSchema.Type
type StorageSettingsWire = typeof StorageSettingsResponseSchema.Type
type StorageOverviewWire = typeof StorageOverviewResponseSchema.Type
type StorageCleanupActionWire = typeof StorageCleanupActionResponseSchema.Type
type StorageCleanupPlanWire = typeof StorageCleanupPlanResponseSchema.Type
type StorageCleanupRunWire = typeof StorageCleanupRunResponseSchema.Type

const mapCategory = (category: StorageCategoryWire) => ({
  id: category.id,
  label: category.label,
  totalBytes: category.total_bytes,
  itemCount: category.item_count,
  description: category.description,
  detail: category.detail
})

const mapStatus = (status: StorageStatusWire) => ({
  totalBytes: status.total_bytes,
  budget:
    status.budget.kind === STORAGE_LIMIT.limited
      ? {
          kind: status.budget.kind,
          maxBytes: status.budget.max_bytes,
          overBudgetBytes: status.budget.over_budget_bytes
        }
      : status.budget,
  checkedAt: status.checked_at,
  categories: status.categories.map(mapCategory)
})

const mapSettingsValue = (settings: StorageSettingsWire): StorageSettings => ({
  maxSpace: settings.max_space,
  allowArchivedSessionDeletion: settings.allow_archived_session_deletion,
  allowInactiveSessionDeletion: settings.allow_inactive_session_deletion,
  inactiveSessionDays: settings.inactive_session_days,
  minimumCurrentSessions: settings.minimum_current_sessions
})

const mapOverviewValue = (overview: StorageOverviewWire) => ({
  status: mapStatus(overview.status),
  settings: mapSettingsValue(overview.settings)
})

const mapAction = (action: StorageCleanupActionWire) => ({
  kind: action.kind,
  resourceId: action.resource_id,
  name: action.name,
  sizeBytes: action.size_bytes,
  agents: action.agents,
  sideChats: action.side_chats,
  description: action.description
})

const mapPlanValue = (plan: StorageCleanupPlanWire) => ({
  beforeBytes: plan.before_bytes,
  target:
    plan.target.kind === STORAGE_LIMIT.limited
      ? {
          kind: plan.target.kind,
          budgetBytes: plan.target.budget_bytes,
          targetBytes: plan.target.target_bytes
        }
      : plan.target,
  estimatedAfterBytes: plan.estimated_after_bytes,
  estimatedReclaimableBytes: plan.estimated_reclaimable_bytes,
  attainable: plan.attainable,
  actions: plan.actions.map(mapAction),
  blockers: [...plan.blockers],
  createdAt: plan.created_at
})

const mapRunValue = (run: StorageCleanupRunWire) => ({
  reclaimedBytes: run.reclaimed_bytes,
  actionsCompleted: run.actions_completed,
  overview: mapOverviewValue(run.overview)
})

export type StorageCategory = Mapped<typeof mapCategory>
export type StorageStatus = Mapped<typeof mapStatus>
export type StorageBudget = StorageStatus["budget"]
export type StorageOverview = Mapped<typeof mapOverviewValue>
export type StorageCleanupAction = Mapped<typeof mapAction>
export type StorageCleanupPlan = Mapped<typeof mapPlanValue>
export type StorageCleanupTarget = StorageCleanupPlan["target"]
export type StorageCleanupRun = Mapped<typeof mapRunValue>

export interface PreparedStorageCleanupPreview {
  readonly body: string
  readonly decode: (value: unknown) => StorageCleanupPlan
}

export interface PreparedStorageCleanupRequest {
  readonly body: string
  readonly decode: (value: unknown) => StorageCleanupRun
}

const storagePlanIds = new WeakMap<StorageCleanupPlan, string>()

export const mapSettings = (settings: StorageSettingsWire): StorageSettings =>
  mapSettingsValue(settings)
export const mapOverview = (overview: StorageOverviewWire): StorageOverview =>
  mapOverviewValue(overview)

export const mapPlan = (plan: StorageCleanupPlanWire): StorageCleanupPlan => {
  const mapped: StorageCleanupPlan = mapPlanValue(plan)
  storagePlanIds.set(mapped, plan.plan_id)
  return mapped
}

export const getStoragePlanId = (plan: StorageCleanupPlan): string | undefined =>
  storagePlanIds.get(plan)

export const decodeStorageCleanupRunForPlanEffect = (
  value: unknown,
  expectedPlanId: string,
  maxActions: number
): Effect.Effect<StorageCleanupRun, Schema.SchemaError, never> =>
  Schema.decodeUnknownEffect(
    StorageCleanupRunResponseSchema.check(
      Schema.makeFilter((run) => {
        if (run.plan_id !== expectedPlanId) {
          return { path: ["plan_id"], issue: "does not match the requested cleanup plan" }
        }
        if (run.actions_completed > maxActions) {
          return { path: ["actions_completed"], issue: "exceeds the requested cleanup plan" }
        }
        return undefined
      })
    )
  )(value).pipe(Effect.map(mapRunValue))

export const currentSessionToWire = (
  current: StorageCleanupContext["currentSession"]
): typeof CurrentSessionSchema.Type =>
  current.kind === STORAGE_CURRENT_SESSION.session
    ? { kind: current.kind, session_id: current.sessionId }
    : current

export const currentSessionFromWire = (
  current: typeof CurrentSessionSchema.Type
): StorageCleanupContext["currentSession"] =>
  current.kind === STORAGE_CURRENT_SESSION.session
    ? { kind: current.kind, sessionId: current.session_id }
    : current
