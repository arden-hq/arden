import type { RunApproval } from "@arden-hq/protocol/runs";
import { getChatHistoryApi } from "@/api/chat";
import { respondToApprovalAt, respondToApprovalForSpaceAt } from "@/actions/approvals";
import { navigateToSession } from "@/actions/navigation";
import { getState, setState } from "@/stores";
import { resolveConnection } from "@/actions/connections";
import { pendingConnectionFromSnapshot } from "@/domain/approval/connectionSnapshot";
import { approvalFromRun, approvalFromSnapshot } from "@/domain/approval/approvalSnapshot";
import {
  approvalDecisionChoices,
  standingGrantOf,
  type ApprovalDecision
} from "@/domain/approval/approvalDecision";
import type { PlacedApproval } from "@/lib/notifications/approvalTarget";
import { showNotice } from "@/lib/toast/toast";
import { RefreshQueue } from "@/lib/data/refreshQueue";
import { isApiStatus } from "@/api/core";
import { refreshTasks } from "@/stores/tasks";
import { fetchInbox } from "@/actions/inbox-view";

export type RunApprovalDecision = ApprovalDecision | "check_connection" | "decline_connection";

function runApprovalMutation(
  item: RunApproval,
  decision: RunApprovalDecision
): () => Promise<void> {
  if (decision === "check_connection" || decision === "decline_connection") {
    if (item.kind !== "integration_connection" || item.connection === null)
      throw new Error("This request is not a connection decision.");
    const connection = pendingConnectionFromSnapshot(item.connection);
    return () =>
      resolveConnection(
        { ...connection, decisionDelivery: item.decision_delivery ?? connection.decisionDelivery },
        decision === "check_connection"
      );
  }
  if (item.connection !== null)
    throw new Error("Use the connection controls to answer this request.");
  const choices = approvalDecisionChoices(approvalFromRun(item));
  if (
    decision !== "approve" &&
    decision !== "reject" &&
    !choices.always.some((place) => place.decision === decision)
  ) {
    throw new Error("This approval does not offer that decision.");
  }
  const address = { runId: item.run_id, toolId: item.tool_call_id };
  const mutation =
    decision === "allow_for_space"
      ? () => respondToApprovalForSpaceAt(address)
      : () =>
          respondToApprovalAt(
            address,
            decision !== "reject",
            "",
            standingGrantOf(decision),
            item.presentation?.needs_grant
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
  const { runtime } = await getChatHistoryApi({ sessionId: target.session_id, limit: 1 });
  const state = getState();
  if (state.currentSessionId !== displaySessionId) {
    throw new Error("The Chat changed while opening this approval.");
  }
  const approval = runtime.pending_approvals.find(
    (candidate) =>
      candidate.session_id === target.session_id &&
      candidate.run_id === target.run_id &&
      candidate.tool_id === target.tool_call_id
  );
  if (approval) {
    state.addPendingApproval(approvalFromSnapshot(approval));
    state.focusApproval({ runId: target.run_id, toolId: target.tool_call_id });
    return "chat";
  }
  const connection = runtime.pending_connections.find(
    (candidate) =>
      candidate.session_id === target.session_id &&
      candidate.run_id === target.run_id &&
      candidate.tool_id === target.tool_call_id
  );
  if (connection) {
    const focused = pendingConnectionFromSnapshot(connection);
    setState((current) => ({
      pendingConnections: [
        focused,
        ...current.pendingConnections.filter(
          (candidate) =>
            candidate.runId !== focused.runId ||
            candidate.toolId !== focused.toolId ||
            candidate.connectionId !== focused.connectionId
        )
      ]
    }));
    return "connection";
  }
  state.resolvePendingApproval({ runId: target.run_id, toolId: target.tool_call_id });
  setState((current) => ({
    pendingConnections: current.pendingConnections.filter(
      (candidate) =>
        candidate.runId !== target.run_id ||
        candidate.toolId !== target.tool_call_id ||
        candidate.sessionId !== target.session_id
    )
  }));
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
  if (item.kind === "integration_connection") await reconcileConnection(item, mutate);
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
    const currentSessionId = before.currentSessionId;
    const approvals = before.pendingApprovals.flatMap((approval) =>
      approval.sessionId === sessionId && approval.runId
        ? [{ runId: approval.runId, toolId: approval.toolId }]
        : []
    );
    const connections = before.pendingConnections
      .filter((connection) => connection.sessionId === sessionId)
      .map(({ runId, toolId, connectionId }) => ({ runId, toolId, connectionId }));
    const { runtime } = await getChatHistoryApi({ sessionId, limit: 1 });
    const fresh = getState();
    if (fresh.currentSessionId !== currentSessionId) return;
    for (const approval of approvals) {
      if (
        !fresh.pendingApprovals.some(
          (candidate) =>
            candidate.sessionId === sessionId &&
            candidate.runId === approval.runId &&
            candidate.toolId === approval.toolId
        )
      )
        continue;
      if (
        runtime.pending_approvals.some(
          (candidate) =>
            candidate.run_id === approval.runId && candidate.tool_id === approval.toolId
        )
      )
        continue;
      fresh.resolvePendingApproval(approval);
    }
    for (const connection of connections) {
      if (
        !fresh.pendingConnections.some(
          (candidate) =>
            candidate.sessionId === sessionId &&
            candidate.runId === connection.runId &&
            candidate.toolId === connection.toolId &&
            candidate.connectionId === connection.connectionId
        )
      )
        continue;
      if (
        runtime.pending_connections.some(
          (candidate) =>
            candidate.run_id === connection.runId &&
            candidate.tool_id === connection.toolId &&
            candidate.connection_id === connection.connectionId
        )
      )
        continue;
      fresh.resolvePendingConnection(connection.runId, connection.toolId, connection.connectionId);
    }
  });
}
