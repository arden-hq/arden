import type { ApprovalNeededEvent } from "@arden-hq/protocol";
import {
  APPROVAL_ASKED,
  APPROVAL_ASKER,
  APPROVAL_CARD,
  APPROVAL_DIFF,
  APPROVAL_PREVIEW,
  type ApprovalAsked,
  type ApprovalAsker,
  type ApprovalCard,
  type ApprovalDiff,
  type ApprovalPreview,
  type RuntimeApprovalSnapshot
} from "@arden-hq/protocol/chat";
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

interface ApprovalFacts {
  readonly asked: ApprovalAsked;
  readonly preview: ApprovalPreview;
  readonly diff: ApprovalDiff;
  readonly card: ApprovalCard;
  readonly asker: ApprovalAsker;
}

function factsOf(
  facts: ApprovalFacts
): Pick<ApprovalState, "presentation" | "diff" | "preview" | "askedAt" | "work"> {
  return {
    presentation: facts.card.kind === APPROVAL_CARD.presented ? facts.card.presentation : null,
    diff: facts.diff.kind === APPROVAL_DIFF.diff ? facts.diff.patch : null,
    preview: facts.preview.kind === APPROVAL_PREVIEW.preview ? facts.preview.text : null,
    askedAt: facts.asked.kind === APPROVAL_ASKED.recorded ? facts.asked.at : null,
    work: facts.asker.kind === APPROVAL_ASKER.work ? facts.asker.work : null
  };
}

export function approvalFromEvent(event: ApprovalNeededEvent): ApprovalState {
  return {
    toolId: event.tool_id,
    toolName: event.name,
    ...factsOf(event),
    path: null,
    status: "pending",
    source: event.decision_route.source_kind,
    runId: event.run_id,
    sessionId: event.decision_route.source_session_id,
    action: event.action,
    rulePlaces: event.rule_places,
    canAttachFolderToSpace: event.can_attach_folder_to_space,
    actions: event.actions
  };
}

export function approvalFromSnapshot(approval: RuntimeApprovalSnapshot): ApprovalState {
  return {
    toolId: approval.tool_id,
    toolName: approval.tool_name,
    ...factsOf({
      asked: { kind: APPROVAL_ASKED.recorded, at: approval.requested_at },
      preview: approval.preview,
      diff: approval.diff,
      card: approval.card,
      asker: approval.asker
    }),
    path: null,
    status: "pending",
    source: approval.source,
    runId: approval.run_id,
    sessionId: approval.session_id,
    action: approval.action,
    rulePlaces: approval.rule_places,
    canAttachFolderToSpace: approval.can_attach_folder_to_space,
    actions: approval.actions
  };
}

export function approvalFromRun(approval: RunApproval): ApprovalState {
  return {
    toolId: approval.tool_call_id,
    toolName: approval.tool_name,
    ...factsOf({
      asked: { kind: APPROVAL_ASKED.recorded, at: approval.at },
      preview: approval.preview,
      diff: approval.diff,
      card: approval.card,
      asker: { kind: APPROVAL_ASKER.chat }
    }),
    path: null,
    status: "pending",
    source:
      approval.decision_delivery === RUN_APPROVAL_DECISION_DELIVERY.deferred
        ? DECISION_ROUTE_SOURCE_KIND.deferred
        : DECISION_ROUTE_SOURCE_KIND.run,
    runId: approval.run_id,
    sessionId: approval.session_id,
    action:
      approval.kind === RUN_APPROVAL_KIND.toolOutcome
        ? RUN_APPROVAL_ACTION.verifyOutcome
        : approval.action,
    rulePlaces: approval.rule_places,
    canAttachFolderToSpace: approval.can_attach_folder_to_space,
    actions: approval.actions
  };
}

export function approvalAnsweredBy(approval: ApprovalState, address: ApprovalAddress): boolean {
  return approval.toolId === address.toolId && approval.runId === address.runId;
}
