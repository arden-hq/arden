import { presentationText } from "@/domain/approval/approvalFields";
import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import type { ApprovalState } from "@/stores/activity-types";
import { approvalControls } from "@/domain/approval/approvalControls";
import { readSiteSecretApproval } from "@/domain/approval/siteSecretApproval";
import { readVaultKeyApproval, VAULT_KEY_APPROVAL_KIND } from "@/domain/approval/vaultKeyApproval";
import { readVaultCardApproval } from "@/domain/approval/vaultCardApproval";
import { siteGrantScope } from "@/domain/approval/approvalSiteGrant";
import { savedPlace, savedPlaceLabel } from "@/lib/format/savedIn";
import { toolDisplay } from "@/domain/tool-display";
import { TOOL_DISPLAY_CARD } from "@/lib/protocolValues/tools";
import { RULE_SAVED_IN_KIND, RUN_APPROVAL_ACTION } from "@/lib/protocolValues/runs";

export const APPROVAL_DOCUMENT_KIND = { calendar: "calendar", mail: "mail" } as const;

type ApprovalDocumentKind = (typeof APPROVAL_DOCUMENT_KIND)[keyof typeof APPROVAL_DOCUMENT_KIND];

export function approvalDocumentKind(toolName: string): ApprovalDocumentKind | undefined {
  const display = toolDisplay(toolName);
  if (display.mail !== undefined) return APPROVAL_DOCUMENT_KIND.mail;
  if (display.card === TOOL_DISPLAY_CARD.calendar) return APPROVAL_DOCUMENT_KIND.calendar;
  return undefined;
}

export const APPROVAL_DECISION = {
  approve: "approve",
  reject: "reject",
  alwaysAllow: "always_allow",
  alwaysAllowEverywhere: "always_allow_everywhere",
  allowForSpace: "allow_for_space"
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
      return "default";
    case APPROVAL_DECISION.alwaysAllowEverywhere:
      return "everywhere";
    case APPROVAL_DECISION.approve:
    case APPROVAL_DECISION.reject:
    case APPROVAL_DECISION.allowForSpace:
      return "none";
  }
}

export interface AlwaysAllowPlace {
  readonly label: string;
  readonly decision: Exclude<ApprovalDecision, "approve" | "reject">;
}

export interface ApprovalDecisionChoices {
  readonly kind: "permission" | "outcome";
  readonly always: readonly AlwaysAllowPlace[];
}

export function approvalDecisionChoices(approval: ApprovalState): ApprovalDecisionChoices {
  if (approval.action === RUN_APPROVAL_ACTION.verifyOutcome) return { kind: "outcome", always: [] };
  return { kind: "permission", always: alwaysAllowPlaces(approval) };
}

function alwaysAllowPlaces(approval: ApprovalState): readonly AlwaysAllowPlace[] {
  if (readSiteSecretApproval(approval.toolName, approval.presentation) !== null) return [];
  if (readVaultCardApproval(approval.toolName, approval.presentation) !== null) return [];
  const extras = approvalControls(approval).extras;
  const folders: AlwaysAllowPlace[] = [];
  if (extras && approval.canAttachFolderToSpace)
    folders.push({ label: "In this Space", decision: "allow_for_space" });
  if (folders.length > 0) return folders;
  const covers = commandRuleWords(approval);
  const rules = (approval.rulePlaces ?? []).map((place): AlwaysAllowPlace => ({
    label: covers === undefined ? savedPlaceLabel(place) : `${covers} ${savedPlace(place)}`,
    decision:
      place.kind === RULE_SAVED_IN_KIND.everywhere ? "always_allow_everywhere" : "always_allow"
  }));
  if (rules.length > 0) return rules;
  const site = extras ? siteGrantScope(approval.toolName, approval.presentation) : undefined;
  return site === undefined ? [] : [{ label: site, decision: "always_allow" }];
}

export function approvalDecisionLabels(approval: ApprovalState | undefined): {
  approve: string;
  reject: string;
} {
  if (approval?.action === RUN_APPROVAL_ACTION.verifyOutcome)
    return { approve: "It completed", reject: "It did not complete" };
  const document = approval && approvalDocumentKind(approval.toolName);
  if (document && approval.presentation)
    return {
      approve: presentationText(approval.presentation.approve_label) ?? DECISION_WORD.allowOnce,
      reject:
        presentationText(approval.presentation.reject_label) ??
        (document === APPROVAL_DOCUMENT_KIND.mail ? "Discard" : "Cancel")
    };
  if (
    approval &&
    (readSiteSecretApproval(approval.toolName, approval.presentation) !== null ||
      readVaultKeyApproval(approval.toolName, approval.presentation)?.kind ===
        VAULT_KEY_APPROVAL_KIND.ask ||
      readVaultCardApproval(approval.toolName, approval.presentation) !== null)
  )
    return {
      approve:
        (approval.presentation && presentationText(approval.presentation.approve_label)) ??
        DECISION_WORD.allowOnce,
      reject:
        (approval.presentation && presentationText(approval.presentation.reject_label)) ??
        DECISION_WORD.deny
    };
  return { approve: DECISION_WORD.allowOnce, reject: DECISION_WORD.deny };
}

export function commandRuleWords(approval: ApprovalState): string | undefined {
  return (approval.presentation && presentationText(approval.presentation.grant_rule)) ?? undefined;
}
