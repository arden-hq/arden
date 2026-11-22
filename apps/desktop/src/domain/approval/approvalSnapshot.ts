import type { ApprovalNeededEvent } from "@arden-hq/protocol";
import type { RuntimeApprovalSnapshot } from "@arden-hq/protocol/chat";
import type { RunApproval } from "@arden-hq/protocol/runs";
import type { ApprovalState } from "@/stores/types";

export interface ApprovalAddress {
  runId: string;
  toolId: string;
}

export function approvalFromEvent(event: ApprovalNeededEvent): ApprovalState {
  return {
    toolId: event.tool_id,
    toolName: event.name,
    presentation: event.presentation ?? undefined,
    path: event.path ?? undefined,
    diff: event.diff ?? undefined,
    preview: event.content_preview ?? undefined,
    status: "pending",
    ...(event.decision_route === undefined ? {} : { source: event.decision_route.source_kind }),
    runId: event.run_id ?? undefined,
    sessionId: event.decision_route?.source_session_id ?? event.session_id ?? undefined,
    action: event.action ?? undefined,
    expiresAt: event.expires_at ?? undefined,
    rulePlaces: event.rule_places,
    canAttachFolderToSpace: event.can_attach_folder_to_space ?? undefined,
    grantFolder: event.grant_folder,
    work: event.work
  };
}

export function approvalFromSnapshot(approval: RuntimeApprovalSnapshot): ApprovalState {
  return {
    toolId: approval.tool_id,
    toolName: approval.tool_name,
    presentation: approval.presentation ?? undefined,
    diff: approval.diff ?? undefined,
    preview: approval.preview ?? undefined,
    status: "pending",
    ...(approval.source === undefined ? {} : { source: approval.source }),
    ...(approval.requested_at == null ? {} : { askedAt: approval.requested_at }),
    runId: approval.run_id ?? undefined,
    sessionId: approval.session_id ?? undefined,
    action: approval.action ?? undefined,
    expiresAt: approval.expires_at ?? undefined,
    rulePlaces: approval.rule_places,
    canAttachFolderToSpace: approval.can_attach_folder_to_space ?? undefined,
    grantFolder: approval.grant_folder,
    work: approval.work
  };
}

export function approvalFromRun(approval: RunApproval): ApprovalState {
  return {
    toolId: approval.tool_call_id,
    toolName: approval.tool_name,
    presentation: approval.presentation ?? undefined,
    diff: approval.diff ?? undefined,
    preview: approval.preview ?? undefined,
    status: "pending",
    source: approval.decision_delivery === "deferred" ? "deferred" : "run",
    askedAt: approval.at,
    runId: approval.run_id,
    sessionId: approval.session_id,
    action: approval.kind === "tool_outcome" ? "verify_outcome" : approval.action,
    rulePlaces: approval.rule_places,
    canAttachFolderToSpace: approval.can_attach_folder_to_space,
    grantFolder: approval.grant_folder
  };
}

export function approvalAnsweredBy(approval: ApprovalState, address: ApprovalAddress): boolean {
  return approval.toolId === address.toolId && approval.runId === address.runId;
}
