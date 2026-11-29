import {
  currentSessionFromWire,
  StorageBackfillsSchema,
  StorageCleanupContextRequestSchema,
  StorageCleanupPlanSchema,
  StorageCleanupRequestSchema,
  StorageCleanupRunSchema,
  StorageFilesSchema,
  StorageOverviewSchema,
  StorageRetentionSchema,
  StorageSettingsPatchRequestSchema,
  StorageSettingsSchema
} from "@arden-hq/protocol/effect/storage"
import {
  STORAGE_LIMIT,
  type StorageCleanupPlan,
  type StorageOverview,
  type StorageSettings
} from "@arden-hq/protocol/storage"
import { Effect } from "effect"
import { BackfillStore } from "../../persistence/backfills/store.js"
import { StoragePolicyStore } from "../../persistence/storage/store.js"
import { StorageMaintenance } from "../../storage/service.js"
import { defineRoutes } from "../route.js"

const settingsResponse = (settings: StorageSettings) => ({
  max_space: settings.maxSpace,
  allow_archived_session_deletion: settings.allowArchivedSessionDeletion,
  allow_inactive_session_deletion: settings.allowInactiveSessionDeletion,
  inactive_session_days: settings.inactiveSessionDays,
  minimum_current_sessions: settings.minimumCurrentSessions
})

const overviewResponse = (overview: StorageOverview) => ({
  status: {
    total_bytes: overview.status.totalBytes,
    budget:
      overview.status.budget.kind === STORAGE_LIMIT.limited
        ? {
            kind: overview.status.budget.kind,
            max_bytes: overview.status.budget.maxBytes,
            over_budget_bytes: overview.status.budget.overBudgetBytes
          }
        : overview.status.budget,
    checked_at: overview.status.checkedAt,
    categories: overview.status.categories.map((category) => ({
      id: category.id,
      label: category.label,
      total_bytes: category.totalBytes,
      item_count: category.itemCount,
      description: category.description,
      detail: category.detail
    }))
  },
  settings: settingsResponse(overview.settings)
})

const cleanupPlanResponse = (id: string, plan: StorageCleanupPlan) => ({
  plan_id: id,
  before_bytes: plan.beforeBytes,
  target:
    plan.target.kind === STORAGE_LIMIT.limited
      ? {
          kind: plan.target.kind,
          budget_bytes: plan.target.budgetBytes,
          target_bytes: plan.target.targetBytes
        }
      : plan.target,
  estimated_after_bytes: plan.estimatedAfterBytes,
  estimated_reclaimable_bytes: plan.estimatedReclaimableBytes,
  attainable: plan.attainable,
  actions: plan.actions.map((action) => ({
    kind: action.kind,
    resource_id: action.resourceId,
    name: action.name,
    size_bytes: action.sizeBytes,
    agents: action.agents,
    side_chats: action.sideChats,
    description: action.description
  })),
  blockers: plan.blockers,
  created_at: plan.createdAt
})

export const storageRoutes = defineRoutes(
  Effect.gen(function* () {
    const storage = yield* StorageMaintenance
    const policy = yield* StoragePolicyStore
    const backfills = yield* BackfillStore
    return { storage, policy, backfills }
  }),
  (r) => [
    r.get("/storage/backfills", { success: StorageBackfillsSchema }, (_req, { backfills }) =>
      backfills.progress().pipe(Effect.map((list) => ({ backfills: list })))
    ),
    r.get("/storage/files", { success: StorageFilesSchema }, (_req, { storage }) =>
      storage.files()
    ),
    r.get("/storage/retention", { success: StorageRetentionSchema }, (_req, { policy }) =>
      policy.retention().pipe(
        Effect.map((value) => ({
          agent_trace: value.agentTrace,
          wiki_history: value.wikiHistory
        }))
      )
    ),
    r.put(
      "/storage/retention",
      { success: StorageRetentionSchema, payload: StorageRetentionSchema },
      ({ payload }, { policy }) =>
        policy
          .updateRetention({
            agentTrace: payload.agent_trace,
            wikiHistory: payload.wiki_history
          })
          .pipe(
            Effect.map((value) => ({
              agent_trace: value.agentTrace,
              wiki_history: value.wikiHistory
            }))
          )
    ),
    r.get("/storage", { success: StorageOverviewSchema }, (_req, { storage }) =>
      storage.overview().pipe(Effect.map(overviewResponse))
    ),
    r.post("/storage/tidy", { success: StorageOverviewSchema }, (_req, { storage }) =>
      storage.tidy().pipe(Effect.map(overviewResponse))
    ),
    r.get("/storage/settings", { success: StorageSettingsSchema }, (_req, { policy }) =>
      policy.settings().pipe(Effect.map(settingsResponse))
    ),
    r.patch(
      "/storage/settings",
      { success: StorageOverviewSchema, payload: StorageSettingsPatchRequestSchema },
      ({ payload }, { storage }) =>
        storage
          .updateSettings({
            maxSpace: payload.max_space,
            allowArchivedSessionDeletion: payload.allow_archived_session_deletion,
            allowInactiveSessionDeletion: payload.allow_inactive_session_deletion,
            inactiveSessionDays: payload.inactive_session_days,
            minimumCurrentSessions: payload.minimum_current_sessions
          })
          .pipe(Effect.map(overviewResponse))
    ),
    r.post(
      "/storage/cleanup/preview",
      { success: StorageCleanupPlanSchema, payload: StorageCleanupContextRequestSchema },
      ({ payload }, { storage }) =>
        storage
          .preview({
            currentSession: currentSessionFromWire(payload.current_session),
            pinnedSessionIds: payload.pinned_session_ids
          })
          .pipe(Effect.map(({ id, plan }) => cleanupPlanResponse(id, plan)))
    ),
    r.post(
      "/storage/cleanup",
      { success: StorageCleanupRunSchema, payload: StorageCleanupRequestSchema },
      ({ payload }, { storage }) =>
        storage
          .execute(payload.plan_id, {
            currentSession: currentSessionFromWire(payload.current_session),
            pinnedSessionIds: payload.pinned_session_ids
          })
          .pipe(
            Effect.map((receipt) => ({
              plan_id: receipt.planId,
              reclaimed_bytes: receipt.reclaimedBytes,
              actions_completed: receipt.actionsCompleted,
              overview: overviewResponse(receipt.overview)
            }))
          )
    )
  ]
)
