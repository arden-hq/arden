import { appendError } from "@/actions/_shared";
import { GooglePermissionIssue } from "@/domain/approval/googleConsent";
import type { JsonValue } from "@arden-hq/protocol";
import { getChatHistoryApi, submitToolResult } from "@/api/chat";
import { answerHere } from "@/actions/decisions";
import { ApiError } from "@/api/core";
import { refreshSpaces } from "@/actions/spaces/records";
import { fetchInbox } from "@/actions/inbox-view";
import { refreshTasks, taskApprovalAt, useTaskStore, type TaskState } from "@/stores/tasks";
import { allowGoogleGrant } from "@/actions/googleGrant";
import { approveWhenGranted, type GrantNeed } from "@/domain/approval/grantConsent";
import { getState, type ApprovalState, type State } from "@/stores";
import type { RunApproval } from "@arden-hq/protocol/runs";
import { clearApprovalEditsDraft } from "@/domain/approval/approvalEdits";
import {
  approvalAnsweredBy,
  approvalFromRun,
  type ApprovalAddress
} from "@/domain/approval/approvalSnapshot";
import { approvalControls } from "@/domain/approval/approvalControls";
import { type StandingGrant, STANDING_GRANT } from "@/domain/approval/approvalDecision";
import { userErrorText } from "@/lib/format/userErrorText";
import { INBOX_ITEM_SOURCE } from "@/lib/protocolValues/inbox";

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
        item.source === INBOX_ITEM_SOURCE.approval &&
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

async function submitApprovalResolution(
  address: ApprovalAddress,
  resolution: ApprovalResolution
): Promise<void> {
  const pending = pendingDecisionAt(address);
  if (
    pending &&
    !approvalControls(pending).extras &&
    (resolution.feedback.trim().length > 0 ||
      (resolution.standing !== STANDING_GRANT.none && pending.rulePlaces.length === 0) ||
      resolution.attachFolderToSpace ||
      resolution.editedArguments !== undefined ||
      resolution.alternative !== undefined)
  ) {
    throw new Error("This approval can only be approved once or rejected.");
  }
  if (resolution.approved && resolution.alternative === undefined) {
    await approveWhenGranted(
      pending?.presentation?.needs_grant ?? resolution.need,
      allowGoogleGrant
    );
  }
  const own = getState().pendingApprovals.some(
    (approval) =>
      approval.toolId === address.toolId &&
      (approval.runId === null || approval.runId === address.runId)
  );
  const decision = {
    address: {
      kind: "approval",
      runId: address.runId,
      toolId: address.toolId,
      askedAt: pending?.askedAt ?? null
    },
    sessionId: pending?.sessionId ?? null,
    attempt: crypto.randomUUID()
  } as const;
  try {
    await answerHere(decision, async () => {
      try {
        await submitToolResult({
          run_id: address.runId,
          tool_id: address.toolId,
          result: resolution.feedback,
          approved: resolution.approved,
          grant_standing: resolution.standing !== STANDING_GRANT.none,
          ...(resolution.standing === STANDING_GRANT.everywhere
            ? { grant_list: "global" as const }
            : {}),
          ...(resolution.attachFolderToSpace ? { attach_folder_to_space: true } : {}),
          ...(resolution.editedArguments === undefined
            ? {}
            : { edited_arguments: resolution.editedArguments }),
          ...(resolution.alternative === undefined ? {} : { alternative: resolution.alternative })
        });
      } catch (error) {
        if (!(error instanceof ApiError) || !pending?.sessionId) throw error;
        const { runtime } = await getChatHistoryApi({ sessionId: pending.sessionId, limit: 1 });
        if (
          runtime.pending_approvals.some(
            (item) => item.run_id === address.runId && item.tool_id === address.toolId
          )
        )
          throw error;
      }
      if (getState().pendingApprovals.some((approval) => approvalAnsweredBy(approval, address)))
        clearApprovalEditsDraft(address.toolId);
    });
    if (resolution.attachFolderToSpace) {
      void refreshSpaces().catch(() => undefined);
    }
  } finally {
    if (!own)
      await Promise.all([
        fetchInbox(),
        refreshTasks(pending?.sessionId == null ? undefined : { runSessionId: pending.sessionId })
      ]);
  }
}

export async function respondToApprovalAt(
  address: ApprovalAddress,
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

export async function respondToApprovalForSpaceAt(address: ApprovalAddress): Promise<void> {
  await submitApprovalResolution(address, {
    approved: true,
    feedback: "",
    standing: "none",
    attachFolderToSpace: true
  });
}

export async function respondToApproval(
  toolId: string,
  approved: boolean,
  feedback = "",
  standing: StandingGrant = "none",
  runIdHint: string | null = null
): Promise<void> {
  const s = getState();
  const approval = s.pendingApprovals.find(
    (a) => a.toolId === toolId && (runIdHint === null || a.runId === runIdHint)
  );
  const runId = runIdHint ?? approval?.runId ?? s.currentRunId;
  if (!runId) return;
  try {
    await respondToApprovalAt({ runId, toolId }, approved, feedback, standing);
  } catch (error) {
    reportApprovalFailure(error);
    return;
  }
}

export async function respondToApprovalWithEdits(
  toolId: string,
  editedArguments: Readonly<Record<string, JsonValue>>,
  runIdHint: string | null = null,
  { standing = "none" }: { standing?: StandingGrant } = {}
): Promise<void> {
  const state = getState();
  const approval = state.pendingApprovals.find(
    (candidate) =>
      candidate.toolId === toolId && (runIdHint === null || candidate.runId === runIdHint)
  );
  const runId = runIdHint ?? approval?.runId ?? state.currentRunId;
  if (!runId) return;
  try {
    await submitApprovalResolution(
      { runId, toolId },
      {
        approved: true,
        feedback: "",
        standing,
        attachFolderToSpace: false,
        editedArguments
      }
    );
  } catch (error) {
    reportApprovalFailure(error);
  }
}

export async function respondToApprovalAsDraft(
  toolId: string,
  editedArguments: Readonly<Record<string, JsonValue>> | undefined,
  runIdHint?: string
): Promise<void> {
  const state = getState();
  const approval = state.pendingApprovals.find(
    (candidate) =>
      candidate.toolId === toolId && (runIdHint === null || candidate.runId === runIdHint)
  );
  const runId = runIdHint ?? approval?.runId ?? state.currentRunId;
  if (!runId) return;
  try {
    await submitApprovalResolution(
      { runId, toolId },
      {
        approved: true,
        feedback: "",
        standing: "none",
        attachFolderToSpace: false,
        editedArguments,
        alternative: "draft"
      }
    );
  } catch (error) {
    reportApprovalFailure(error);
  }
}

export async function respondToApprovalForSpace(toolId: string, runIdHint?: string): Promise<void> {
  const state = getState();
  const approval = state.pendingApprovals.find(
    (candidate) =>
      candidate.toolId === toolId && (runIdHint === null || candidate.runId === runIdHint)
  );
  const runId = runIdHint ?? approval?.runId ?? state.currentRunId;
  if (!runId) return;
  try {
    await respondToApprovalForSpaceAt({ runId, toolId });
  } catch (error) {
    reportApprovalFailure(error);
  }
}

function reportApprovalFailure(error: unknown): void {
  if (error instanceof GooglePermissionIssue) return;
  appendError(userErrorText(error));
}
