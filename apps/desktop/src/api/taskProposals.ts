import {
  taskProposalDecoders,
  taskProposalRequests,
  taskProposalRoutes,
  type ResolveTaskProposalInput,
  type ResolveTaskProposalResponse,
  type TaskProposalConflict,
  type TaskProposal,
  type TaskProposalList,
  type TaskProposalScope
} from "@arden-hq/protocol/proposals";
import { apiJson, isApiStatus } from "@/api/core";

export type { ResolveTaskProposalInput, TaskProposal, TaskProposalConflict, TaskProposalScope };

export function taskProposalConflictOf(error: unknown): TaskProposalConflict | undefined {
  if (!isApiStatus(error, 409)) return undefined;
  try {
    return taskProposalDecoders.conflict(error.data);
  } catch {
    return undefined;
  }
}

export function fetchTaskProposals(scope: TaskProposalScope): Promise<TaskProposalList> {
  return apiJson<TaskProposalList>(taskProposalRoutes.list(scope));
}

export function resolveTaskProposal(
  proposalId: string,
  input: ResolveTaskProposalInput
): Promise<ResolveTaskProposalResponse> {
  return apiJson<ResolveTaskProposalResponse>(taskProposalRoutes.resolve(proposalId), {
    method: "POST",
    body: taskProposalRequests.resolve(input)
  });
}
