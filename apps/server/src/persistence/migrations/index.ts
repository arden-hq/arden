import type { DatabaseSync } from "node:sqlite"
import { threadMetadataObject } from "./0174_thread_metadata_object.js"
import { activeContextWindowOnly } from "./0175_active_context_window_only.js"
import { toolResultsAsToolMessages } from "./0176_tool_results_as_tool_messages.js"
import { interactionRole } from "./0177_interaction_role.js"
import { taskHoldStartedAt } from "./0178_task_hold_started_at.js"
import { taskHoldStartLegacy } from "./0179_task_hold_start_legacy.js"
import { spaceReviewOwner } from "./0180_space_review_owner.js"
import { toolCallPlannedFrom } from "./0181_tool_call_planned_from.js"
import { spaceReviewChatsSessionIndex } from "./0182_space_review_chats_session_index.js"
import { mainSpace } from "./0183_main_space.js"
import { eventsHandlerId } from "./0184_events_handler.js"
import { itemsUnrouted } from "./0185_items_unrouted.js"
import { deliveryMessageId } from "./0186_delivery_message_id.js"
import { runtimeRecordRun } from "./0187_runtime_record_run.js"
import { toolCallParents } from "./0188_tool_call_parents.js"
import { streamRecords } from "./0189_stream_records.js"
import { spaceJobKeys } from "./0190_space_job_keys.js"
import { workflowErrorStates } from "./0191_workflow_error_states.js"
import { computerStepStates } from "./0192_computer_step_states.js"
import { limitSettingsStates } from "./0193_limit_settings_states.js"
import { skipRunWithEvent } from "./0194_skip_run_with_event.js"
import { triggerContextStates } from "./0195_trigger_context_states.js"
import { triggerStates } from "./0196_trigger_states.js"
import { todoItemStates } from "./0197_todo_item_states.js"
import { navigationStates } from "./0198_navigation_states.js"
import { lifecycleEventLinks } from "./0199_lifecycle_event_links.js"
import { sessionSnapshotStates } from "./0200_session_snapshot_states.js"
import { memoryContextStates } from "./0201_memory_context_states.js"
import { retireStuckDeliveries } from "./0202_retire_stuck_deliveries.js"
import { retireHomeLetter } from "./0203_retire_home_letter.js"
import { automationPermissionRules } from "./0204_automation_permission_rules.js"
import { pendingApprovals } from "./0205_pending_approvals.js"
import { dropRehydrationAndMaintenance } from "./0206_drop_rehydration_and_maintenance.js"
import { retireSpaceReview } from "./0207_retire_space_review.js"
import { dropRunTellsAndEntityRunId } from "./0208_drop_run_tells_and_entity_run_id.js"
import { collapseAskSideTables } from "./0209_collapse_ask_side_tables.js"
import { nativeTranscriptFts5 } from "./0210_native_transcript_fts5.js"
import { spaceTaskRefs } from "./0211_space_task_refs.js"
import { taskCallArgumentRefs } from "./0212_task_call_argument_refs.js"
import { connectionItemRefs } from "./0213_connection_item_refs.js"
import { storedRefForms } from "./0214_stored_ref_forms.js"
import { retireReadTimeUpgraders } from "./0215_retire_read_time_upgraders.js"
import { spaceArchiveApprovalRefs } from "./0216_space_archive_approval_refs.js"
import { handoffRole } from "./0217_handoff_role.js"
import { asideModelRole } from "./0218_aside_model_role.js"
import { savedScripts } from "./0219_saved_scripts.js"
import { runModelUsageServedStop } from "./0220_run_model_usage_served_stop.js"
import { retireTaskProposals } from "./0221_retire_task_proposals.js"
import { proactivePrep } from "./0222_proactive_prep.js"
import { retireSearchModelSettings } from "./0223_retire_search_model_settings.js"
import { wikiPageReads } from "./0224_wiki_page_reads.js"
import { signalControlsAndHealth } from "./0225_signal_controls_and_health.js"
import { healthDailySummaries } from "./0226_health_daily_summaries.js"
import { questionTimerContinue } from "./0227_question_timer_continue.js"
import { quietRunEventPrecedence } from "./0228_quiet_run_event_precedence.js"
import { removeBlockLoop } from "./0229_remove_block_loop.js"
import { retireNov2026Backfills } from "./0230_retire_nov_2026_backfills.js"
import { spaceTasksWorkPageIndexes } from "./0231_space_tasks_work_page_indexes.js"
import { modelServiceTier } from "./0232_model_service_tier.js"
import { sessionServiceTier } from "./0233_session_service_tier.js"
import { messageReactions } from "./0234_message_reactions.js"
import { mailCompositions } from "./0236_mail_compositions.js"
import { postPreps } from "./0237_post_preps.js"
import { retireFocusChoices } from "./0238_retire_focus_choices.js"
import { retireNov132026Backfills } from "./0239_retire_nov13_2026_backfills.js"
import { detachCompiledRules } from "./0240_detach_compiled_rules.js"
import { retireMessageAuthors } from "./0241_retire_message_authors.js"
import { contextVm } from "./0242_context_vm.js"
import { retireToolDiscoveryCompat } from "./0243_retire_tool_discovery_compat.js"
import { durableWaits } from "./0244_durable_waits.js"
import { scriptReplayOwnership } from "./0245_script_replay_ownership.js"
import { terminalNotices } from "./0246_terminal_notices.js"
import { scriptAccessAndSteps } from "./0247_script_access_and_steps.js"
import { terminalIdSequence } from "./0248_terminal_id_sequence.js"
import { scriptDecisions } from "./0249_script_decisions.js"
import { scriptVariables } from "./0250_script_variables.js"
import { scriptRunBudgets } from "./0251_script_run_budgets.js"
import { permissionRuleOrigins } from "./0235_permission_rule_origins.js"

export const FOREIGN_KEY_CHECK = {
  enforced: "enforced",
  rebuilds: "rebuilds",
  whole: "whole"
} as const

export type MigrationForeignKeys =
  | { readonly kind: typeof FOREIGN_KEY_CHECK.enforced }
  | { readonly kind: typeof FOREIGN_KEY_CHECK.rebuilds; readonly tables: ReadonlyArray<string> }
  | { readonly kind: typeof FOREIGN_KEY_CHECK.whole }

export interface Migration {
  readonly version: number
  readonly name: string
  readonly foreignKeys?: MigrationForeignKeys
  readonly up: (database: DatabaseSync) => void
}

export const BASELINE_VERSION = 173

export const migrations: ReadonlyArray<Migration> = [
  threadMetadataObject,
  activeContextWindowOnly,
  toolResultsAsToolMessages,
  interactionRole,
  taskHoldStartedAt,
  taskHoldStartLegacy,
  spaceReviewOwner,
  toolCallPlannedFrom,
  spaceReviewChatsSessionIndex,
  mainSpace,
  eventsHandlerId,
  itemsUnrouted,
  deliveryMessageId,
  runtimeRecordRun,
  toolCallParents,
  streamRecords,
  spaceJobKeys,
  workflowErrorStates,
  computerStepStates,
  limitSettingsStates,
  skipRunWithEvent,
  triggerContextStates,
  triggerStates,
  todoItemStates,
  navigationStates,
  lifecycleEventLinks,
  sessionSnapshotStates,
  memoryContextStates,
  retireStuckDeliveries,
  retireHomeLetter,
  automationPermissionRules,
  pendingApprovals,
  dropRehydrationAndMaintenance,
  retireSpaceReview,
  dropRunTellsAndEntityRunId,
  collapseAskSideTables,
  nativeTranscriptFts5,
  spaceTaskRefs,
  taskCallArgumentRefs,
  connectionItemRefs,
  storedRefForms,
  retireReadTimeUpgraders,
  spaceArchiveApprovalRefs,
  handoffRole,
  asideModelRole,
  savedScripts,
  runModelUsageServedStop,
  retireTaskProposals,
  proactivePrep,
  retireSearchModelSettings,
  wikiPageReads,
  signalControlsAndHealth,
  healthDailySummaries,
  questionTimerContinue,
  quietRunEventPrecedence,
  removeBlockLoop,
  retireNov2026Backfills,
  spaceTasksWorkPageIndexes,
  modelServiceTier,
  sessionServiceTier,
  messageReactions,
  permissionRuleOrigins,
  mailCompositions,
  postPreps,
  retireFocusChoices,
  retireNov132026Backfills,
  detachCompiledRules,
  retireMessageAuthors,
  contextVm,
  retireToolDiscoveryCompat,
  durableWaits,
  scriptReplayOwnership,
  terminalNotices,
  scriptAccessAndSteps,
  terminalIdSequence,
  scriptDecisions,
  scriptVariables,
  scriptRunBudgets
]

export const checkMigrationOrder = (list: ReadonlyArray<Migration>): number => {
  list.forEach((migration, index) => {
    const expected = BASELINE_VERSION + 1 + index
    if (migration.version !== expected) {
      throw new Error(
        `Migration ${migration.name} has version ${migration.version}; expected ${expected}`
      )
    }
  })
  return list.at(-1)?.version ?? BASELINE_VERSION
}

export const LATEST_SCHEMA_VERSION = checkMigrationOrder(migrations)
