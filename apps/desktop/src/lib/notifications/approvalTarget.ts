import type { RunApproval } from "@arden-hq/protocol/runs";

export type ApprovalTarget = Pick<RunApproval, "session_id" | "run_id" | "tool_call_id">;

export type PlacedApproval = ApprovalTarget & Pick<RunApproval, "destination_session_id">;
