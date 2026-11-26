import type { ApprovalNeededEvent } from "@arden-hq/protocol";
import type { RuntimeApprovalSnapshot } from "@arden-hq/protocol/chat";
import type { RunApproval } from "@arden-hq/protocol/runs";
import type { ApprovalState } from "@/stores/activity-types";
import { DECISION_ROUTE_SOURCE_KIND } from "@/lib/protocolValues/chat";
import {
  RUN_APPROVAL_ACTION,
  RUN_APPROVAL_DECISION_DELIVERY,
  RUN_APPROVAL_KIND
} from "@/lib/protocolValues/runs";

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
    source:
      approval.decision_delivery === RUN_APPROVAL_DECISION_DELIVERY.deferred
        ? DECISION_ROUTE_SOURCE_KIND.deferred
        : DECISION_ROUTE_SOURCE_KIND.run,
    askedAt: approval.at,
    runId: approval.run_id,
    sessionId: approval.session_id,
    action:
      approval.kind === RUN_APPROVAL_KIND.toolOutcome
        ? RUN_APPROVAL_ACTION.verifyOutcome
        : approval.action,
    rulePlaces: approval.rule_places ?? [],
    canAttachFolderToSpace: approval.can_attach_folder_to_space ?? false,
    work: null
  };
}

export function approvalAnsweredBy(approval: ApprovalState, address: ApprovalAddress): boolean {
  return approval.toolId === address.toolId && approval.runId === address.runId;
}
