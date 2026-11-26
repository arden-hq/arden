import {
  taskProposalDecoders,
  taskProposalRequests,
  taskProposalRoutes,
  type ResolveTaskProposalInput,
  type ResolveTaskProposalResponse,
  type TaskProposalConflict,
  type TaskProposalReview,
  type TaskProposalReviewStatus,
  type RecheckTaskProposalInput,
  type TaskProposal,
  type TaskProposalList,
  type TaskProposalScope
} from "@arden-hq/protocol/proposals";
import { apiDecoded, isApiStatus } from "@/api/core";

export type {
  ResolveTaskProposalInput,
  TaskProposal,
  TaskProposalConflict,
  TaskProposalReview,
  TaskProposalReviewStatus,
  TaskProposalScope
};

export function taskProposalConflictOf(error: unknown): TaskProposalConflict | undefined {
  if (!isApiStatus(error, 409)) return undefined;
  try {
    return taskProposalDecoders.conflict(error.data);
  } catch {
    return undefined;
  }
}

export function fetchTaskProposals(scope: TaskProposalScope): Promise<TaskProposalList> {
  return apiDecoded(taskProposalRoutes.list(scope), taskProposalDecoders.list);
}

export function fetchTaskProposalReview(proposalId: string): Promise<TaskProposalReviewStatus> {
  return apiDecoded(taskProposalRoutes.recheck(proposalId), taskProposalDecoders.reviewStatus);
}

export function requestTaskProposalReview(
  proposalId: string,
  input: RecheckTaskProposalInput
): Promise<TaskProposalReview> {
  return apiDecoded(taskProposalRoutes.recheck(proposalId), taskProposalDecoders.review, {
    method: "POST",
    body: taskProposalRequests.recheck(input)
  });
}

export function resolveTaskProposal(
  proposalId: string,
  input: ResolveTaskProposalInput
): Promise<ResolveTaskProposalResponse> {
  return apiDecoded(taskProposalRoutes.resolve(proposalId), taskProposalDecoders.resolve, {
    method: "POST",
    body: taskProposalRequests.resolve(input)
  });
}
