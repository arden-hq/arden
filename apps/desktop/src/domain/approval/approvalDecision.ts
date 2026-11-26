import { presentationText } from "@/domain/approval/approvalFields";
import {
  APPROVAL_ACTION_DECISION,
  type ApprovalActionKind,
  type ApprovalActionOption,
  type ApprovalStandingDecision
} from "@arden-hq/protocol/chat";
import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import type { ApprovalState } from "@/stores/activity-types";

export const APPROVAL_DECISION = {
  approve: APPROVAL_ACTION_DECISION.approve,
  reject: APPROVAL_ACTION_DECISION.reject,
  alwaysAllow: APPROVAL_ACTION_DECISION.alwaysAllow,
  alwaysAllowEverywhere: APPROVAL_ACTION_DECISION.alwaysAllowEverywhere,
  allowForSpace: APPROVAL_ACTION_DECISION.allowForSpace
} as const;
export type ApprovalDecision = (typeof APPROVAL_DECISION)[keyof typeof APPROVAL_DECISION];

export const STANDING_GRANT = {
  none: "none",
  default: "default",
  everywhere: "everywhere"
} as const;
export type StandingGrant = (typeof STANDING_GRANT)[keyof typeof STANDING_GRANT];

export function standingGrantOf(decision: ApprovalDecision): StandingGrant {
  switch (decision) {
    case APPROVAL_DECISION.alwaysAllow:
      return STANDING_GRANT.default;
    case APPROVAL_DECISION.alwaysAllowEverywhere:
      return STANDING_GRANT.everywhere;
    case APPROVAL_DECISION.approve:
    case APPROVAL_DECISION.reject:
    case APPROVAL_DECISION.allowForSpace:
      return STANDING_GRANT.none;
  }
}

export type AlwaysAllowPlace = ApprovalActionOption<ApprovalStandingDecision>;

export interface ApprovalDecisionChoices {
  readonly kind: ApprovalActionKind;
  readonly always: readonly AlwaysAllowPlace[];
}

export function approvalDecisionChoices(
  approval: Pick<ApprovalState, "actions">
): ApprovalDecisionChoices {
  return {
    kind: approval.actions.kind,
    always: approval.actions.standing
  };
}

export function approvalDecisionLabels(approval: Pick<ApprovalState, "actions"> | undefined): {
  approve: string;
  reject: string;
} {
  if (approval === undefined) {
    return { approve: DECISION_WORD.allowOnce, reject: DECISION_WORD.deny };
  }
  return {
    approve: approval.actions.primary.label,
    reject: approval.actions.reject.label
  };
}

export function commandRuleWords(
  approval: Pick<ApprovalState, "presentation">
): string | undefined {
  return (approval.presentation && presentationText(approval.presentation.grant_rule)) ?? undefined;
}
