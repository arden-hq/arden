import { isRuleSavedIn, type RuleSavedIn } from "@arden-hq/protocol/runs";
export interface ToolApprovalFact {
  readonly by: "user" | "mode" | "helper";
  readonly decision: "approved" | "rejected";
  readonly reason?: string;
  readonly mode?: "safe" | "allow";
  readonly saved_rule?: true;
  readonly saved_in?: RuleSavedIn;
  readonly feedback?: string;
  readonly rule?: string;
  readonly edits?: ReadonlyArray<ApprovalEdit>;
}

interface ApprovalEdit {
  readonly field: string;
  readonly label: string;
  readonly from: string;
  readonly to: string;
}

export function approvalFactFromToolResultData(data: unknown): ToolApprovalFact | undefined {
  if (!data || typeof data !== "object") return undefined;
  const record = data as { approval?: unknown; approval_rule?: unknown; approval_edits?: unknown };
  const fact = record.approval;
  if (!fact || typeof fact !== "object") return undefined;
  const { by, decision, mode, saved_rule, saved_in, feedback, reason } = fact as Record<
    string,
    unknown
  >;
  if (
    (by !== "user" && by !== "mode" && by !== "helper") ||
    (decision !== "approved" && decision !== "rejected")
  )
    return undefined;
  return {
    by,
    decision,
    ...(mode === "safe" || mode === "allow" ? { mode } : {}),
    ...(saved_rule === true ? { saved_rule: true } : {}),
    ...(isRuleSavedIn(saved_in) ? { saved_in } : {}),
    ...(typeof feedback === "string" && feedback.length > 0 ? { feedback } : {}),
    ...(typeof reason === "string" && reason.length > 0 ? { reason } : {}),
    ...(typeof record.approval_rule === "string" && record.approval_rule.length > 0
      ? { rule: record.approval_rule }
      : {}),
    ...(by === "user" && Array.isArray(record.approval_edits)
      ? { edits: record.approval_edits.filter(isApprovalEdit) }
      : {})
  };
}

function isApprovalEdit(value: unknown): value is ApprovalEdit {
  if (!value || typeof value !== "object") return false;
  const { field, label, from, to } = value as Record<string, unknown>;
  return (
    typeof field === "string" &&
    typeof label === "string" &&
    typeof from === "string" &&
    typeof to === "string"
  );
}
