import type { RunApproval } from "@arden-hq/protocol/runs";
import type { RunLocalInstructionSource } from "@arden-hq/protocol/runs";
import type { UsageDailyCell } from "@arden-hq/protocol/runs";
import type { RunQuestion } from "@arden-hq/protocol/runs";
import type { RuleSavedIn } from "@arden-hq/protocol/runs";
import type { RunApprovalWork } from "@arden-hq/protocol/runs";

export const RUN_APPROVAL_DECISION_DELIVERY = {
  deferred: "deferred",
  blocking: "blocking"
} as const satisfies Record<string, RunApproval["decision_delivery"]>;

export const RUN_LOCAL_INSTRUCTION_SOURCE_STATUS = {
  truncated: "truncated",
  empty: "empty",
  unreadable: "unreadable",
  loaded: "loaded"
} as const satisfies Record<string, RunLocalInstructionSource["status"]>;

export const MODEL_CALL_KIND = {
  chat: "chat",
  runActivity: "run_activity",
  capture: "capture",
  chatTitle: "chat_title",
  letterSubject: "letter_subject",
  chatTriage: "chat_triage",
  focusOffer: "focus_offer",
  spaceOverview: "space_overview",
  spaceInstructions: "space_instructions",
  automationDescription: "automation_description",
  recipeDraft: "recipe_draft",
  itemRouting: "item_routing",
  helperReview: "helper_review",
  claimCheck: "claim_check",
  compaction: "compaction",
  automationPrefilter: "automation_prefilter",
  spaceReviewGate: "space_review_gate",
  composerShortcut: "composer_shortcut"
} as const;

export const USAGE_DAILY_CELL_ORIGIN = {
  automation: "automation",
  user: "user"
} as const satisfies Record<string, UsageDailyCell["origin"]>;

export const RUN_APPROVAL_KIND = {
  toolApproval: "tool_approval",
  toolOutcome: "tool_outcome",
  integrationConnection: "integration_connection"
} as const;

export const RUN_APPROVAL_ACTION = { verifyOutcome: "verify_outcome" } as const;

export const RULE_SAVED_IN_KIND = {
  space: "space",
  system: "system",
  everywhere: "everywhere"
} as const satisfies Record<string, RuleSavedIn["kind"]>;

export const RUN_APPROVAL_WORK_KIND = {
  task: "task",
  automation: "automation"
} as const satisfies Record<string, RunApprovalWork["kind"]>;

export const RUN_ORIGIN_KIND = {
  chat: "chat",
  automation: "automation",
  task: "task",
  space: "space",
  unrecorded: "unrecorded"
} as const satisfies Record<string, RunQuestion["context"]["origin"]["kind"]>;

export {
  ANSWER_WITHDRAWAL_REASON as RUN_QUESTION_WITHDRAWAL_REASON,
  RUN_QUESTION_ANSWER as RUN_QUESTION_ANSWER_KIND,
  RUN_QUESTION_CONTINUATION as RUN_QUESTION_CONTINUATION_KIND,
  RUN_QUESTION_STATUS,
  RUN_QUESTION_TIMER_STATUS
} from "@arden-hq/protocol/runs";
