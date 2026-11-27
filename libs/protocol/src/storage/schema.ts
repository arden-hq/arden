import { Schema } from "effect"
import { PositiveIntSchema } from "../common/schema.js"

export const STORAGE_LIMIT = { unlimited: "unlimited", limited: "limited" } as const
export const STORAGE_CURRENT_SESSION = { none: "none", session: "session" } as const
export const STORAGE_CLEANUP_ACTION = {
  delete_archived_session: "delete_archived_session",
  delete_inactive_session: "delete_inactive_session"
} as const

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

export type StorageCategoryId =
  | "chats"
  | "channels"
  | "agents"
  | "knowledge"
  | "skills"
  | "housekeeping"
  | "other"

export type StorageCleanupActionKind =
  (typeof STORAGE_CLEANUP_ACTION)[keyof typeof STORAGE_CLEANUP_ACTION]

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

export type StorageSpaceLimit = typeof MaxSpaceSchema.Type
export type StorageSettingsWire = typeof StorageSettingsPatchRequestSchema.Type
export type StorageCleanupContextWire = typeof StorageCleanupContextRequestSchema.Type

export interface StorageCategoryWire {
  readonly id: StorageCategoryId
  readonly label: string
  readonly total_bytes: number
  readonly item_count: number
  readonly description: string
  readonly detail: string
}

export type StorageBudgetWire =
  | { readonly kind: typeof STORAGE_LIMIT.unlimited }
  | {
      readonly kind: typeof STORAGE_LIMIT.limited
      readonly max_bytes: number
      readonly over_budget_bytes: number
    }

export interface StorageStatusWire {
  readonly total_bytes: number
  readonly budget: StorageBudgetWire
  readonly checked_at: string
  readonly categories: readonly StorageCategoryWire[]
}

export interface StorageOverviewWire {
  readonly status: StorageStatusWire
  readonly settings: StorageSettingsWire
}

export interface StorageCleanupActionWire {
  readonly kind: StorageCleanupActionKind
  readonly resource_id: string
  readonly name: string
  readonly size_bytes: number
  readonly agents: number
  readonly side_chats: number
  readonly description: string
}

export type StorageCleanupTargetWire =
  | { readonly kind: typeof STORAGE_LIMIT.unlimited }
  | {
      readonly kind: typeof STORAGE_LIMIT.limited
      readonly budget_bytes: number
      readonly target_bytes: number
    }

export interface StorageCleanupPlanWire {
  readonly plan_id: string
  readonly before_bytes: number
  readonly target: StorageCleanupTargetWire
  readonly estimated_after_bytes: number
  readonly estimated_reclaimable_bytes: number
  readonly attainable: boolean
  readonly actions: readonly StorageCleanupActionWire[]
  readonly blockers: readonly string[]
  readonly created_at: string
}

export interface StorageCleanupRunWire {
  readonly plan_id: string
  readonly reclaimed_bytes: number
  readonly actions_completed: number
  readonly overview: StorageOverviewWire
}

export interface StorageSettings {
  readonly maxSpace: StorageSpaceLimit
  readonly allowArchivedSessionDeletion: boolean
  readonly allowInactiveSessionDeletion: boolean
  readonly inactiveSessionDays: number
  readonly minimumCurrentSessions: number
}

export interface StorageCleanupContext {
  readonly currentSession:
    | { readonly kind: typeof STORAGE_CURRENT_SESSION.none }
    | { readonly kind: typeof STORAGE_CURRENT_SESSION.session; readonly sessionId: string }
  readonly pinnedSessionIds: readonly string[]
}

export interface StorageCategory {
  readonly id: StorageCategoryId
  readonly label: string
  readonly totalBytes: number
  readonly itemCount: number
  readonly description: string
  readonly detail: string
}

export interface StorageOverview {
  readonly status: {
    readonly totalBytes: number
    readonly budget:
      | { readonly kind: typeof STORAGE_LIMIT.unlimited }
      | {
          readonly kind: typeof STORAGE_LIMIT.limited
          readonly maxBytes: number
          readonly overBudgetBytes: number
        }
    readonly checkedAt: string
    readonly categories: readonly StorageCategory[]
  }
  readonly settings: StorageSettings
}

export interface StorageCleanupAction {
  readonly kind: StorageCleanupActionKind
  readonly resourceId: string
  readonly name: string
  readonly sizeBytes: number
  readonly agents: number
  readonly sideChats: number
  readonly description: string
}

export type StorageCleanupTarget =
  | { readonly kind: typeof STORAGE_LIMIT.unlimited }
  | {
      readonly kind: typeof STORAGE_LIMIT.limited
      readonly budgetBytes: number
      readonly targetBytes: number
    }

export interface StorageCleanupPlan {
  readonly beforeBytes: number
  readonly target: StorageCleanupTarget
  readonly estimatedAfterBytes: number
  readonly estimatedReclaimableBytes: number
  readonly attainable: boolean
  readonly actions: readonly StorageCleanupAction[]
  readonly blockers: readonly string[]
  readonly createdAt: string
}

export interface StorageCleanupRun {
  readonly reclaimedBytes: number
  readonly actionsCompleted: number
  readonly overview: StorageOverview
}

export const DEFAULT_STORAGE_SETTINGS: StorageSettings = Object.freeze({
  maxSpace: { kind: STORAGE_LIMIT.unlimited },
  allowArchivedSessionDeletion: false,
  allowInactiveSessionDeletion: false,
  inactiveSessionDays: 90,
  minimumCurrentSessions: 100
})

export const currentSessionFromWire = (
  current: typeof CurrentSessionSchema.Type
): StorageCleanupContext["currentSession"] =>
  current.kind === STORAGE_CURRENT_SESSION.session
    ? { kind: current.kind, sessionId: current.session_id }
    : current
