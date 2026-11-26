import type { ApprovalNeededEvent } from "@arden-hq/protocol";
import type { RuntimeApprovalSnapshot } from "@arden-hq/protocol/chat";
import type { RunApproval } from "@arden-hq/protocol/runs";
import type { ApprovalState } from "@/stores/activity-types";

export interface ApprovalAddress {
  runId: string;
  toolId: string;
}

export function approvalFromEvent(event: ApprovalNeededEvent): ApprovalState {
  return {
    toolId: event.tool_id,
    toolName: event.name,
    presentation: event.presentation ?? null,
    path: event.path ?? null,
    diff: event.diff ?? null,
    preview: event.content_preview ?? null,
    status: "pending",
    source: event.decision_route?.source_kind ?? null,
    askedAt: null,
    runId: event.run_id ?? null,
    sessionId: event.decision_route?.source_session_id ?? event.session_id ?? null,
    action: event.action ?? null,
    rulePlaces: event.rule_places ?? [],
    canAttachFolderToSpace: event.can_attach_folder_to_space ?? false,
    work: event.work ?? null
  };
}

export function approvalFromSnapshot(approval: RuntimeApprovalSnapshot): ApprovalState {
  return {
    toolId: approval.tool_id,
    toolName: approval.tool_name,
    presentation: approval.presentation ?? null,
    path: null,
    diff: approval.diff ?? null,
    preview: approval.preview ?? null,
    status: "pending",
    source: approval.source ?? null,
    askedAt: approval.requested_at ?? null,
    runId: approval.run_id ?? null,
    sessionId: approval.session_id ?? null,
    action: approval.action ?? null,
    rulePlaces: approval.rule_places ?? [],
    canAttachFolderToSpace: approval.can_attach_folder_to_space ?? false,
    work: approval.work ?? null
  };
}

export function approvalFromRun(approval: RunApproval): ApprovalState {
  return {
    toolId: approval.tool_call_id,
    toolName: approval.tool_name,
    presentation: approval.presentation ?? null,
    path: null,
    diff: approval.diff ?? null,
    preview: approval.preview ?? null,
    status: "pending",
    source: approval.decision_delivery === "deferred" ? "deferred" : "run",
    askedAt: approval.at,
    runId: approval.run_id,
    sessionId: approval.session_id,
    action: approval.kind === "tool_outcome" ? "verify_outcome" : approval.action,
    rulePlaces: approval.rule_places ?? [],
    canAttachFolderToSpace: approval.can_attach_folder_to_space ?? false,
    work: null
  };
}

export function approvalAnsweredBy(approval: ApprovalState, address: ApprovalAddress): boolean {
  return approval.toolId === address.toolId && approval.runId === address.runId;
}
