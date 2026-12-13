import { sameJson } from "@arden-hq/std/json";
import { presentationGrant } from "@/domain/approval/approvalFields";
import { appendError } from "@/actions/_shared";
import { GooglePermissionIssue } from "@/domain/approval/googleConsent";
import type { JsonValue } from "@arden-hq/protocol";
import {
  APPROVAL_ACTION_DECISION,
  APPROVAL_ALTERNATIVE,
  APPROVAL_CARD_DETAIL,
  APPROVED_AS,
  ARGUMENT_EDITS,
  DECISION_ASKED,
  FOLDER_ATTACH,
  GRANT_LIST,
  RELAY_COMMAND,
  STANDING_GRANT as PROTOCOL_STANDING_GRANT,
  TOOL_DECISION,
  type StandingGrant as ProtocolStandingGrant,
  type ToolResultInput
} from "@arden-hq/protocol/chat";
import { submitToolResult } from "@/api/chat";
import { answerHere } from "@/actions/decisions";
import { steerMessage } from "@/actions/steering";
import { ApiError } from "@/api/core";
import { refreshSpaces } from "@/actions/spaces/records";
import { fetchInbox } from "@/actions/inbox-view";
import { refreshTasks, taskApprovalAt, useTaskStore, type TaskState } from "@/stores/tasks";
import { allowGoogleGrant } from "@/actions/googleGrant";
import { approveWhenGranted, type GrantNeed } from "@/domain/approval/grantConsent";
import { getState, type ApprovalState, type State } from "@/stores";
import type { RunApproval } from "@arden-hq/protocol/runs";
import {
  approvalKey,
  getApprovalEditsDraft,
  setApprovalEditsDraft,
  setSubmission,
  useApprovalSubmissions,
  type CallArguments
} from "@/domain/approval/approvalEdits";
import { approvalFromRun, type ApprovalAddress } from "@/domain/approval/approvalSnapshot";
import { userErrorText } from "@/lib/format/userErrorText";
import {
  dropReview,
  holdReview,
  REVIEW_AS_ASKED,
  REVIEW_CHOICE,
  REVIEW_ONCE,
  type ReviewChoice,
  type ReviewedApproval,
  type ReviewGrant
} from "@/stores/reviewed-approvals";

export const APPROVAL_DECISION = {
  approve: APPROVAL_ACTION_DECISION.approve,
  reject: APPROVAL_ACTION_DECISION.reject,
  alwaysAllow: APPROVAL_ACTION_DECISION.alwaysAllow,
  alwaysAllowEverywhere: APPROVAL_ACTION_DECISION.alwaysAllowEverywhere,
  allowForSpace: APPROVAL_ACTION_DECISION.allowForSpace
} as const;
export type ApprovalDecision = (typeof APPROVAL_DECISION)[keyof typeof APPROVAL_DECISION];

export type StandingGrant = "none" | "default" | "everywhere";

export function standingGrantOf(decision: ApprovalDecision): StandingGrant {
  switch (decision) {
    case APPROVAL_DECISION.alwaysAllow:
      return "default";
    case APPROVAL_DECISION.alwaysAllowEverywhere:
      return "everywhere";
    case APPROVAL_DECISION.approve:
    case APPROVAL_DECISION.reject:
    case APPROVAL_DECISION.allowForSpace:
      return "none";
  }
}

interface ApprovalResolution {
  readonly approved: boolean;
  readonly need?: GrantNeed | undefined;
  readonly feedback: string;
  readonly standing: StandingGrant;
  readonly attachFolderToSpace: boolean;
  readonly editedArguments?: Readonly<Record<string, JsonValue>> | undefined;
  readonly alternative?: "draft" | undefined;
}

function runApprovalAt(
  inbox: State["inbox"]["view"],
  tasks: Pick<TaskState, "pages">,
  address: ApprovalAddress
): RunApproval | undefined {
  for (const group of inbox?.groups ?? [])
    for (const item of group.items)
      if (
        item.source === "approval" &&
        item.run_id === address.runId &&
        item.tool_call_id === address.toolId
      )
        return item;
  return taskApprovalAt(tasks, address);
}

function pendingDecisionAt(address: ApprovalAddress): ApprovalState | undefined {
  const state = getState();
  const own = state.pendingApprovals.find(
    (approval) => approval.runId === address.runId && approval.toolId === address.toolId
  );
  if (own !== undefined) return own;
  const other = runApprovalAt(state.inbox.view, useTaskStore.getState(), address);
  return other === undefined ? undefined : approvalFromRun(other);
}

function standingGrantInput(standing: StandingGrant): ProtocolStandingGrant {
  if (standing === "none") return { kind: PROTOCOL_STANDING_GRANT.once };
  return {
    kind: PROTOCOL_STANDING_GRANT.standing,
    list: standing === "everywhere" ? GRANT_LIST.global : GRANT_LIST.cardDefault
  };
}

function toolResultInput(
  address: ApprovalAddress,
  resolution: ApprovalResolution,
  askedAt: string | null
): ToolResultInput {
  const grant = standingGrantInput(resolution.standing);
  return {
    runId: address.runId,
    toolId: address.toolId,
    result: resolution.feedback,
    decision: resolution.approved
      ? {
          kind: TOOL_DECISION.approved,
          grant,
          folder: resolution.attachFolderToSpace ? FOLDER_ATTACH.attach : FOLDER_ATTACH.keep,
          edits:
            resolution.editedArguments === undefined
              ? { kind: ARGUMENT_EDITS.asAsked }
              : { kind: ARGUMENT_EDITS.edited, arguments: resolution.editedArguments },
          as: resolution.alternative ?? APPROVED_AS.asAsked
        }
      : { kind: TOOL_DECISION.denied, grant },
    asked:
      askedAt === null
        ? { kind: DECISION_ASKED.unstated }
        : { kind: DECISION_ASKED.at, at: askedAt },
    command: { kind: RELAY_COMMAND.none }
  };
}

function grantOf(resolution: ApprovalResolution): ReviewGrant {
  if (!resolution.approved) return REVIEW_ONCE;
  if (resolution.attachFolderToSpace)
    return { kind: "standing", decision: APPROVAL_DECISION.allowForSpace };
  switch (resolution.standing) {
    case "default":
      return { kind: "standing", decision: APPROVAL_DECISION.alwaysAllow };
    case "everywhere":
      return { kind: "standing", decision: APPROVAL_DECISION.alwaysAllowEverywhere };
    case "none":
      return REVIEW_ONCE;
  }
}

function reviewOf(approval: ApprovalState, resolution: ApprovalResolution): ReviewedApproval {
  let choice: ReviewChoice = REVIEW_CHOICE.deny;
  if (resolution.approved)
    choice = resolution.alternative === undefined ? REVIEW_CHOICE.allow : REVIEW_CHOICE.draft;
  return {
    approval,
    choice,
    grant: grantOf(resolution),
    edits:
      resolution.editedArguments === undefined
        ? REVIEW_AS_ASKED
        : { kind: "edited", arguments: resolution.editedArguments }
  };
}

type ApprovalTarget = ApprovalAddress & { readonly askedAt: string | null };

async function submitApprovalResolution(
  address: ApprovalTarget,
  resolution: ApprovalResolution
): Promise<void> {
  const pending = pendingDecisionAt(address);
  const askedAt = address.askedAt;
  const draft = getApprovalEditsDraft(address);
  if (pending && askedAt !== pending.askedAt)
    throw new Error("This request changed. Review it again.");
  if (pending) {
    const offersStanding = (decision: ApprovalDecision) =>
      pending.actions.standing.some((option) => option.decision === decision);
    const disallowedStanding =
      (resolution.standing === "default" && !offersStanding(APPROVAL_DECISION.alwaysAllow)) ||
      (resolution.standing === "everywhere" &&
        !offersStanding(APPROVAL_DECISION.alwaysAllowEverywhere));
    const disallowedFolder =
      resolution.attachFolderToSpace && !offersStanding(APPROVAL_DECISION.allowForSpace);
    const disallowedEdit = resolution.editedArguments !== undefined && !pending.actions.editable;
    const disallowedAlternative =
      resolution.alternative !== undefined &&
      pending.actions.alternative.kind !== APPROVAL_ALTERNATIVE.offered;
    const disallowedDeferredFeedback =
      pending.source === "deferred" && resolution.feedback.trim().length > 0;
    if (
      disallowedStanding ||
      disallowedFolder ||
      disallowedEdit ||
      disallowedAlternative ||
      disallowedDeferredFeedback
    ) {
      throw new Error("This approval does not offer that decision.");
    }
  }
  const own = getState().pendingApprovals.some(
    (approval) => approvalKey(approval) === approvalKey(address)
  );
  if (resolution.approved) {
    const detail = pending?.actions.detail;
    if (resolution.alternative === "draft") {
      const account = detail?.kind === APPROVAL_CARD_DETAIL.mail ? detail.edit?.account : undefined;
      if (!account) throw new Error("Save draft is no longer available.");
      await allowGoogleGrant({ grant: "gmail_drafts", account });
    } else {
      await approveWhenGranted(
        presentationGrant(pending?.presentation) ?? resolution.need,
        allowGoogleGrant
      );
    }
    const current = pendingDecisionAt(address);
    if (
      (pending &&
        (!current || current.askedAt !== askedAt || !sameJson(pending.actions, current.actions))) ||
      draft !== getApprovalEditsDraft(address)
    )
      throw new Error("This request changed. Review it again.");
  }
  const decision = {
    address: {
      kind: "approval",
      runId: address.runId,
      toolId: address.toolId,
      askedAt
    },
    sessionId: pending?.sessionId ?? null,
    attempt: crypto.randomUUID()
  } as const;
  const review = pending === undefined ? undefined : reviewOf(pending, resolution);
  if (review !== undefined) holdReview(review);
  try {
    await answerHere(decision, async () => {
      await submitToolResult(toolResultInput(address, resolution, askedAt));
      if (draft !== undefined && draft === getApprovalEditsDraft(address))
        setApprovalEditsDraft(address, undefined);
    });
    if (resolution.attachFolderToSpace) {
      void refreshSpaces().catch(() => undefined);
    }
  } catch (error) {
    if (review !== undefined) dropReview(review);
    throw error;
  } finally {
    if (!own)
      await Promise.all([
        fetchInbox(),
        refreshTasks(pending?.sessionId == null ? undefined : { runSessionId: pending.sessionId })
      ]);
  }
}

export async function respondToApprovalAt(
  address: ApprovalTarget,
  approved: boolean,
  feedback = "",
  standing: StandingGrant = "none",
  need?: GrantNeed
): Promise<void> {
  await submitApprovalResolution(address, {
    approved,
    need,
    feedback,
    standing,
    attachFolderToSpace: false
  });
}

export async function respondToApprovalForSpaceAt(address: ApprovalTarget): Promise<void> {
  await submitApprovalResolution(address, {
    approved: true,
    feedback: "",
    standing: "none",
    attachFolderToSpace: true
  });
}

export async function answerApprovalCard(
  approval: ApprovalState,
  decision: ApprovalDecision | typeof APPROVAL_ACTION_DECISION.saveDraft,
  edits?: CallArguments
): Promise<void> {
  const { runId, toolId, askedAt } = approval;
  const key = approvalKey(approval);
  if (useApprovalSubmissions.getState().get(key)?.kind === "busy") return;
  setSubmission(approval, { kind: "busy" });
  try {
    if (runId === null || askedAt === null)
      throw new Error("Reopen this chat to review the latest request.");
    const address = { runId, toolId, askedAt };
    const current = pendingDecisionAt(address);
    if (!current || current.askedAt !== askedAt || !sameJson(approval.actions, current.actions))
      throw new Error("This request changed. Review it again.");
    const saving = decision === APPROVAL_ACTION_DECISION.saveDraft;
    const approved = decision !== APPROVAL_DECISION.reject;
    if (
      approved &&
      approval.actions.editable &&
      !sameJson(edits ?? null, getApprovalEditsDraft(address) ?? null)
    )
      throw new Error("Your edits changed. Review them again.");
    await submitApprovalResolution(address, {
      approved,
      feedback: "",
      standing: saving ? "none" : standingGrantOf(decision),
      attachFolderToSpace: decision === APPROVAL_DECISION.allowForSpace,
      editedArguments: approved ? edits : undefined,
      alternative: saving ? "draft" : undefined
    });
    setSubmission(approval, undefined);
  } catch (error) {
    if (error instanceof GooglePermissionIssue) {
      setSubmission(approval, undefined);
      return;
    }
    const message =
      error instanceof ApiError && error.status === 409
        ? "This request changed. Your edits are still here. Review the latest request before trying again."
        : userErrorText(error);
    setSubmission(approval, { kind: "error", message });
    if (!getState().pendingApprovals.some((candidate) => approvalKey(candidate) === key))
      appendError(message);
  }
}

class ReplyNotSent extends Error {}

export function denyApprovalByReply(
  reason: string,
  address: ApprovalAddress & { readonly askedAt: string }
): Promise<boolean> {
  const pending = getState().pendingApprovals.find(
    (approval) => approval.runId === address.runId && approval.toolId === address.toolId
  );
  if (!pending || pending.askedAt !== address.askedAt) {
    appendError("This request changed. Review it again.");
    return Promise.resolve(false);
  }
  const review: ReviewedApproval = {
    approval: pending,
    choice: REVIEW_CHOICE.deny,
    grant: REVIEW_ONCE,
    edits: REVIEW_AS_ASKED
  };
  holdReview(review);
  const sent = steerMessage(reason, { approvalReply: address });
  answerHere(
    {
      address: {
        kind: "approval",
        runId: address.runId,
        toolId: address.toolId,
        askedAt: address.askedAt
      },
      sessionId: pending?.sessionId ?? null,
      attempt: crypto.randomUUID()
    },
    async () => {
      if (!(await sent)) throw new ReplyNotSent();
    }
  ).catch(() => {
    if (review !== undefined) dropReview(review);
  });
  return sent;
}
