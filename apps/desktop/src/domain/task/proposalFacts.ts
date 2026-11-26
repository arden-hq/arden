import { PROPOSAL_PUT_OFF } from "@/lib/protocolValues/states";
import {
  TASK_PROPOSAL_ORIGIN,
  TASK_PROPOSAL_PLACEMENT,
  TASK_PROPOSAL_STATUS,
  TASK_PROPOSAL_TASK,
  type TaskProposal,
  type TaskProposalRetirement
} from "@arden-hq/protocol/proposals";

export function proposalSpaceId(proposal: TaskProposal): string | null {
  return proposal.placement.kind === TASK_PROPOSAL_PLACEMENT.space
    ? proposal.placement.space_id
    : null;
}

export function proposalChatId(proposal: TaskProposal): string | null {
  return proposal.placement.kind === TASK_PROPOSAL_PLACEMENT.chat
    ? proposal.placement.session_id
    : null;
}

export function proposalSettledAt(proposal: TaskProposal): string | null {
  return proposal.status === TASK_PROPOSAL_STATUS.held ||
    proposal.status === TASK_PROPOSAL_STATUS.offered
    ? null
    : proposal.settled_at;
}

export function proposalPutOffUntil(proposal: TaskProposal): string | null {
  return proposal.status === TASK_PROPOSAL_STATUS.offered &&
    proposal.put_off.kind === PROPOSAL_PUT_OFF.put_off
    ? proposal.put_off.until
    : null;
}

export function proposalStartedItemId(proposal: TaskProposal): string | null {
  return proposal.status === TASK_PROPOSAL_STATUS.accepted &&
    proposal.task.kind === TASK_PROPOSAL_TASK.kept
    ? proposal.task.item_id
    : null;
}

export function proposalRetirement(proposal: TaskProposal): TaskProposalRetirement | null {
  return proposal.status === TASK_PROPOSAL_STATUS.retired ? proposal.retirement : null;
}

export function proposalSourceRun(
  proposal: TaskProposal
): { readonly runId: string; readonly turnId: string } | null {
  return proposal.origin.kind === TASK_PROPOSAL_ORIGIN.run
    ? { runId: proposal.origin.run_id, turnId: proposal.origin.turn_id }
    : null;
}
