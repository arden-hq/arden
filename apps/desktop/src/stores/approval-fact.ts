import type { ValueTable } from "@/lib/valueTable";
import { isRecord } from "@arden-hq/std/json";

interface ApprovalEdit {
  readonly field: string;
  readonly label: string;
  readonly from: string;
  readonly to: string;
}

export type ToolApprovalFact =
  | {
      readonly by: "user";
      readonly decision: "approved" | "rejected";
      readonly feedback: string | null;
      readonly edits: ReadonlyArray<ApprovalEdit>;
    }
  | {
      readonly by: "mode" | "helper";
      readonly decision: "approved" | "rejected";
    };

export const TOOL_APPROVAL_FACT_DECISION: ValueTable<ToolApprovalFact["decision"]> = {
  approved: "approved",
  rejected: "rejected"
};

export const TOOL_APPROVAL_FACT_BY: ValueTable<ToolApprovalFact["by"]> = {
  user: "user",
  mode: "mode",
  helper: "helper"
};

export function approvalFactFromToolResultData(data: unknown): ToolApprovalFact | undefined {
  if (!isRecord(data)) return undefined;
  const fact = data.approval;
  if (!isRecord(fact)) return undefined;
  const { by, decision, feedback } = fact;
  if (
    decision !== TOOL_APPROVAL_FACT_DECISION.approved &&
    decision !== TOOL_APPROVAL_FACT_DECISION.rejected
  )
    return undefined;
  if (by === TOOL_APPROVAL_FACT_BY.mode || by === TOOL_APPROVAL_FACT_BY.helper)
    return { by, decision };
  if (by !== TOOL_APPROVAL_FACT_BY.user) return undefined;
  return {
    by,
    decision,
    feedback: typeof feedback === "string" && feedback.length > 0 ? feedback : null,
    edits: Array.isArray(data.approval_edits) ? data.approval_edits.filter(isApprovalEdit) : []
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
