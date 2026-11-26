import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import type { ApprovalState } from "@/stores/activity-types";
import { approvalControls } from "@/domain/approval/approvalControls";
import { readSiteSecretApproval } from "@/domain/approval/siteSecretApproval";
import { readVaultKeyApproval } from "@/domain/approval/vaultKeyApproval";
import { readVaultCardApproval } from "@/domain/approval/vaultCardApproval";
import { siteGrantScope } from "@/domain/approval/approvalSiteGrant";
import { savedPlace, savedPlaceLabel } from "@/lib/format/savedIn";
import { toolDisplay } from "@/domain/tool-display";

export function approvalDocumentKind(toolName: string): "mail" | "calendar" | undefined {
  const display = toolDisplay(toolName);
  if (display.mail !== undefined) return "mail";
  if (display.card === "calendar") return "calendar";
  return undefined;
}

export type ApprovalDecision =
  | "approve"
  | "reject"
  | "always_allow"
  | "always_allow_everywhere"
  | "allow_for_space";

export type StandingGrant = "none" | "default" | "everywhere";

export function standingGrantOf(decision: ApprovalDecision): StandingGrant {
  switch (decision) {
    case "always_allow":
      return "default";
    case "always_allow_everywhere":
      return "everywhere";
    case "approve":
    case "reject":
    case "allow_for_space":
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
  if (approval.action === "verify_outcome") return { kind: "outcome", always: [] };
  return { kind: "permission", always: alwaysAllowPlaces(approval) };
}

function alwaysAllowPlaces(approval: ApprovalState): readonly AlwaysAllowPlace[] {
  if (readSiteSecretApproval(approval.toolName, approval.presentation) !== null) return [];
  // A payment, or a frame that gets a card, is allowed once each time; nothing is saved as a rule.
  if (readVaultCardApproval(approval.toolName, approval.presentation) !== null) return [];
  const extras = approvalControls(approval).extras;
  const folders: AlwaysAllowPlace[] = [];
  if (extras && approval.canAttachFolderToSpace)
    folders.push({ label: "In this Space", decision: "allow_for_space" });
  if (folders.length > 0) return folders;
  const covers = commandRuleWords(approval);
  const rules = (approval.rulePlaces ?? []).map((place): AlwaysAllowPlace => ({
    label: covers === undefined ? savedPlaceLabel(place) : `${covers} ${savedPlace(place)}`,
    decision: place.kind === "everywhere" ? "always_allow_everywhere" : "always_allow"
  }));
  if (rules.length > 0) return rules;
  const site = extras ? siteGrantScope(approval.toolName, approval.presentation) : undefined;
  return site === undefined ? [] : [{ label: site, decision: "always_allow" }];
}

export function approvalDecisionLabels(approval: ApprovalState | undefined): {
  approve: string;
  reject: string;
} {
  if (approval?.action === "verify_outcome")
    return { approve: "It completed", reject: "It did not complete" };
  const document = approval && approvalDocumentKind(approval.toolName);
  if (document && approval.presentation)
    return {
      approve: approval.presentation.approve_label ?? DECISION_WORD.allowOnce,
      reject: approval.presentation.reject_label ?? (document === "mail" ? "Discard" : "Cancel")
    };
  // A password or key card saves a secret, and a pay card answers with Touch ID; neither only
  // allows an action, so each shows the words the tool sent.
  if (
    approval &&
    (readSiteSecretApproval(approval.toolName, approval.presentation) !== null ||
      readVaultKeyApproval(approval.toolName, approval.presentation)?.kind === "ask" ||
      readVaultCardApproval(approval.toolName, approval.presentation) !== null)
  )
    return {
      approve: approval.presentation?.approve_label ?? DECISION_WORD.allowOnce,
      reject: approval.presentation?.reject_label ?? DECISION_WORD.deny
    };
  return { approve: DECISION_WORD.allowOnce, reject: DECISION_WORD.deny };
}

export function commandRuleWords(approval: ApprovalState): string | undefined {
  return approval.presentation?.grant_rule;
}
