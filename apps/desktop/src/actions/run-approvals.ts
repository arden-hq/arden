import {
  presentationGrant,
  runApprovalConnection,
  runApprovalPresentation
} from "@/domain/approval/approvalFields";
import type { RunApproval } from "@arden-hq/protocol/runs";
import { RUN_APPROVAL_KIND } from "@/lib/protocolValues/runs";
import { getChatHistoryApi } from "@/api/chat";
import { respondToApprovalAt, respondToApprovalForSpaceAt } from "@/actions/approvals";
import { navigateToSession } from "@/actions/navigation";
import { getState } from "@/stores";
import { resolveConnection } from "@/actions/connections";
import { pendingConnectionFromSnapshot } from "@/domain/approval/connectionSnapshot";
import { approvalFromRun, approvalFromSnapshot } from "@/domain/approval/approvalSnapshot";
import {
  approvalAddress,
  connectionAddress,
  type DecisionAddress,
  type FreshRead
} from "@/stores/decision-receipts";
import {
  approvalDecisionChoices,
  standingGrantOf,
  APPROVAL_DECISION
} from "@/domain/approval/approvalDecision";
import type { PlacedApproval } from "@/lib/notifications/approvalTarget";
import { showNotice } from "@/lib/toast/toast";
import { RefreshQueue } from "@/lib/data/refreshQueue";
import { isApiStatus } from "@/api/core";
import { refreshTasks } from "@/stores/tasks";
import { fetchInbox } from "@/actions/inbox-view";

const RUN_APPROVAL_DECISION = {
  ...APPROVAL_DECISION,
  checkConnection: "check_connection",
  declineConnection: "decline_connection"
} as const;
export type RunApprovalDecision =
  (typeof RUN_APPROVAL_DECISION)[keyof typeof RUN_APPROVAL_DECISION];

function runApprovalMutation(
  item: RunApproval,
  decision: RunApprovalDecision
): () => Promise<void> {
  if (
    decision === RUN_APPROVAL_DECISION.checkConnection ||
    decision === RUN_APPROVAL_DECISION.declineConnection
  ) {
    const snapshot = runApprovalConnection(item);
    if (item.kind !== RUN_APPROVAL_KIND.integrationConnection || snapshot === null)
      throw new Error("This request is not a connection decision.");
    const connection = pendingConnectionFromSnapshot(snapshot);
    return () =>
      resolveConnection(
        { ...connection, decisionDelivery: item.decision_delivery },
        decision === RUN_APPROVAL_DECISION.checkConnection
      );
  }
  if (runApprovalConnection(item) !== null)
    throw new Error("Use the connection controls to answer this request.");
  const choices = approvalDecisionChoices(approvalFromRun(item));
  if (
    decision !== RUN_APPROVAL_DECISION.approve &&
    decision !== RUN_APPROVAL_DECISION.reject &&
    !choices.always.some((place) => place.decision === decision)
  ) {
    throw new Error("This approval does not offer that decision.");
  }
  const address = { runId: item.run_id, toolId: item.tool_call_id };
  const mutation =
    decision === RUN_APPROVAL_DECISION.allowForSpace
      ? () => respondToApprovalForSpaceAt(address)
      : () =>
          respondToApprovalAt(
            address,
            decision !== RUN_APPROVAL_DECISION.reject,
            "",
            standingGrantOf(decision),
            presentationGrant(runApprovalPresentation(item))
          );
  return mutation;
}

export async function openRunApprovalAt(
  target: PlacedApproval
): Promise<"chat" | "connection" | "resolved"> {
  const displaySessionId = target.destination_session_id;
  await navigateToSession(displaySessionId);
  if (getState().currentSessionId !== displaySessionId) {
    throw new Error("Couldn’t open the approval’s Chat.");
  }
  const call = {
    kind: "approval",
    runId: target.run_id,
    toolId: target.tool_call_id,
    askedAt: null
  } as const;
  const fresh = await freshRead(target.session_id, [call]);
  if (fresh === undefined) throw new Error("The Chat changed while opening this approval.");
  const asksHere = (card: { readonly runId: string | null; readonly toolId: string }) =>
    card.runId === target.run_id && card.toolId === target.tool_call_id;
  const shown = getState();
  if (shown.pendingApprovals.some(asksHere)) {
    shown.focusApproval({ runId: target.run_id, toolId: target.tool_call_id });
    return "chat";
  }
  if (shown.pendingConnections.some(asksHere)) return "connection";
  showNotice(
    { title: "Approval no longer waiting", detail: "Opened its Chat." },
    `approval-resolved:${target.run_id}:${target.tool_call_id}`
  );
  return "resolved";
}

export async function resolveRunApproval(
  item: RunApproval,
  decision: RunApprovalDecision
): Promise<void> {
  const mutate = runApprovalMutation(item, decision);
  if (item.kind === RUN_APPROVAL_KIND.integrationConnection)
    await reconcileConnection(item, mutate);
  else await mutate();
}

async function reconcileConnection(
  item: RunApproval,
  mutate: () => Promise<unknown>
): Promise<void> {
  try {
    await mutate();
  } catch (error) {
    if (isApiStatus(error, 404, 409)) {
      const { runtime } = await getChatHistoryApi({ sessionId: item.session_id, limit: 1 });
      if (
        !runtime.pending_connections.some(
          (candidate) => candidate.run_id === item.run_id && candidate.tool_id === item.tool_call_id
        )
      )
        return;
    }
    throw error;
  } finally {
    await Promise.all([fetchInbox(), refreshTasks({ runSessionId: item.session_id })]);
  }
}

export async function openRunApproval(item: RunApproval): Promise<void> {
  await openRunApprovalAt(item);
}

const decisionRefreshes = new RefreshQueue<string>();
export function reconcileVisibleDecisions(sessionId: string): Promise<void> {
  const state = getState();
  if (
    !state.pendingApprovals.some((approval) => approval.sessionId === sessionId) &&
    !state.pendingConnections.some((connection) => connection.sessionId === sessionId)
  ) {
    return Promise.resolve();
  }
  return decisionRefreshes.invalidate(sessionId, async () => {
    const before = getState();
    const calls = [
      ...before.pendingApprovals.flatMap((approval) => {
        const address = approval.sessionId === sessionId ? approvalAddress(approval) : undefined;
        return address === undefined ? [] : [address];
      }),
      ...before.pendingConnections
        .filter((connection) => connection.sessionId === sessionId)
        .map(connectionAddress)
    ];
    await freshRead(sessionId, calls);
  });
}

async function freshRead(
  sessionId: string,
  calls: readonly DecisionAddress[]
): Promise<FreshRead | undefined> {
  const read = crypto.randomUUID();
  const projection = getState().currentSessionId;
  getState().startRead({ read, projection, calls });
  try {
    const { runtime } = await getChatHistoryApi({ sessionId, limit: 1 });
    const fresh =
      getState().currentSessionId === projection
        ? {
            pendingApprovals: runtime.pending_approvals.map(approvalFromSnapshot),
            pendingConnections: runtime.pending_connections.map(pendingConnectionFromSnapshot)
          }
        : undefined;
    getState().settleRead(read, fresh);
    return fresh;
  } catch (error) {
    getState().settleRead(read, undefined);
    throw error;
  }
}
