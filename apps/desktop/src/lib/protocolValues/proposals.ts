import type { TaskProposal, TaskProposalReview } from "@arden-hq/protocol/proposals";
import type { TaskProposalRetirementEvidence } from "@arden-hq/protocol/proposals";
import type { ResolveTaskProposalInput } from "@arden-hq/protocol/proposals";

export const TASK_PROPOSAL_STATUS = {
  offered: "offered",
  accepted: "accepted",
  rejected: "rejected",
  expired: "expired",
  retired: "retired",
  held: "held"
} as const satisfies Record<string, TaskProposal["status"]>;

export const TASK_PROPOSAL_REVIEW_STATE = {
  running: "running",
  failed: "failed",
  queued: "queued",
  completed: "completed"
} as const satisfies Record<string, TaskProposalReview["state"]>;

export const TASK_PROPOSAL_PLACE = { space: "space", chat: "chat" } as const;

export const TASK_PROPOSAL_CONFLICT_KIND = {
  settled: "settled",
  proposalChanged: "proposal_changed",
  sourceChanged: "source_changed",
  sourceUnavailable: "source_unavailable",
  spaceUnavailable: "space_unavailable",
  notOffered: "not_offered"
} as const;

export const TASK_PROPOSAL_RETIREMENT_EVIDENCE_KIND = {
  task: "task",
  memory: "memory",
  chat: "chat",
  connectionItem: "connection_item"
} as const satisfies Record<string, TaskProposalRetirementEvidence["kind"]>;

export const TASK_PROPOSAL_DECISION = {
  accept: "accept",
  reject: "reject",
  later: "later"
} as const satisfies Record<string, ResolveTaskProposalInput["decision"]>;
