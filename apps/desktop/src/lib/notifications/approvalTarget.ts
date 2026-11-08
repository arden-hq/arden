import type { RunApproval } from "@arden-hq/protocol/runs";

export type ApprovalTarget = Pick<RunApproval, "session_id" | "run_id" | "tool_call_id">;

export type PlacedApproval = ApprovalTarget & Pick<RunApproval, "destination_session_id">;

const PREFIX = "inbox-approval:v1";

export function approvalNotificationId(target: ApprovalTarget): string {
  return [PREFIX, target.session_id, target.run_id, target.tool_call_id]
    .map((part, index) => (index === 0 ? part : encodeURIComponent(part)))
    .join(":");
}

export function approvalTargetFromNotificationId(id: string): ApprovalTarget | undefined {
  const [kind, version, session, run, tool, extra] = id.split(":");
  if (kind !== "inbox-approval" || version !== "v1" || extra !== undefined) return undefined;
  if (!session || !run || !tool) return undefined;
  try {
    const target = {
      session_id: decodeURIComponent(session),
      run_id: decodeURIComponent(run),
      tool_call_id: decodeURIComponent(tool)
    };
    return Object.values(target).every((part) => part.length > 0) ? target : undefined;
  } catch {
    return undefined;
  }
}
