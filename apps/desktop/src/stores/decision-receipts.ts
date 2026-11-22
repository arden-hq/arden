import type { ServerEvent } from "@arden-hq/protocol";
import type { SessionRuntimeSnapshot } from "@arden-hq/protocol/chat";
import { approvalFromSnapshot } from "@/domain/approval/approvalSnapshot";
import type { ApprovalState, PendingConnection } from "@/stores/types";

export type DecisionAddress =
  | {
      readonly kind: "approval";
      readonly runId: string;
      readonly toolId: string;
      readonly askedAt?: string;
    }
  | {
      readonly kind: "connection";
      readonly runId: string;
      readonly toolId: string;
      readonly connectionId: string;
    };

export type DecisionPhase = "start" | "answered" | "failed";

export async function withDecision<T>(
  tell: (phase: DecisionPhase) => void,
  post: () => Promise<T>
): Promise<T> {
  tell("start");
  try {
    const result = await post();
    tell("answered");
    return result;
  } catch (error) {
    tell("failed");
    throw error;
  }
}

export interface DecisionAttempt {
  readonly address: DecisionAddress;
  readonly sessionId: string | undefined;
  readonly attempt: string;
}

export interface DecisionReceipt {
  readonly address: DecisionAddress;
  readonly sessionId: string | undefined;
  readonly attempt: string | undefined;
  readonly state: "answering" | "answered" | "reading";
}

export interface FreshAsks {
  readonly pendingApprovals: ApprovalState[];
  readonly pendingConnections: PendingConnection[];
  readonly listed: readonly DecisionAddress[];
}

export type FreshRead = Pick<FreshAsks, "pendingApprovals" | "pendingConnections">;

export interface DecisionRead {
  readonly read: string;
  readonly projection: string | undefined;
  readonly calls: readonly DecisionAddress[];
}

export function approvalAddress(approval: {
  readonly runId?: string | undefined;
  readonly toolId: string;
  readonly askedAt?: string | undefined;
}): DecisionAddress | undefined {
  return approval.runId === undefined
    ? undefined
    : {
        kind: "approval",
        runId: approval.runId,
        toolId: approval.toolId,
        ...(approval.askedAt === undefined ? {} : { askedAt: approval.askedAt })
      };
}

export function connectionAddress(connection: {
  readonly runId: string;
  readonly toolId: string;
  readonly connectionId: string;
}): DecisionAddress {
  return {
    kind: "connection",
    runId: connection.runId,
    toolId: connection.toolId,
    connectionId: connection.connectionId
  };
}

export function liveAskOf(event: ServerEvent): DecisionAddress | undefined {
  if (event.replay === true) return undefined;
  if (event.type === "approval_needed")
    return approvalAddress({ runId: event.run_id ?? undefined, toolId: event.tool_id });
  if (event.type === "connection_needed")
    return connectionAddress({
      runId: event.run_id,
      toolId: event.tool_id,
      connectionId: event.connection_id
    });
  return undefined;
}

export function sameDecision(a: DecisionAddress, b: DecisionAddress): boolean {
  if (a.kind === "approval" && b.kind === "approval")
    return (
      a.runId === b.runId &&
      a.toolId === b.toolId &&
      (a.askedAt === undefined || b.askedAt === undefined || a.askedAt === b.askedAt)
    );
  if (a.kind === "connection" && b.kind === "connection")
    return a.runId === b.runId && a.toolId === b.toolId && a.connectionId === b.connectionId;
  return false;
}

export function sameCall(a: DecisionAddress, b: DecisionAddress): boolean {
  return a.runId === b.runId && a.toolId === b.toolId;
}

export function supersedes(receipt: DecisionReceipt, address: DecisionAddress): boolean {
  return receipt.state === "reading"
    ? sameCall(receipt.address, address)
    : sameDecision(receipt.address, address);
}

export function withoutReceipt(
  receipts: readonly DecisionReceipt[],
  address: DecisionAddress | undefined
): readonly DecisionReceipt[] {
  return address === undefined
    ? receipts
    : receipts.filter((receipt) => !supersedes(receipt, address));
}

export function answeredHere(
  receipts: readonly DecisionReceipt[],
  address: DecisionAddress | undefined
): boolean {
  return (
    address !== undefined &&
    receipts.some(
      (receipt) => receipt.state === "answered" && sameDecision(receipt.address, address)
    )
  );
}

export function answering(
  receipts: readonly DecisionReceipt[],
  address: DecisionAddress,
  attempt: string
): DecisionReceipt | undefined {
  return receipts.find(
    (receipt) =>
      receipt.state === "answering" &&
      receipt.attempt === attempt &&
      sameDecision(receipt.address, address)
  );
}

export function listedDecisions(runtime: SessionRuntimeSnapshot): DecisionAddress[] {
  return [
    ...runtime.pending_approvals.flatMap((approval) => {
      const address = approvalAddress(approvalFromSnapshot(approval));
      return address === undefined ? [] : [address];
    }),
    ...runtime.pending_connections.map((connection) =>
      connectionAddress({
        runId: connection.run_id,
        toolId: connection.tool_id,
        connectionId: connection.connection_id
      })
    )
  ];
}

export function approvalsStillAsked(
  approvals: ApprovalState[],
  receipts: readonly DecisionReceipt[]
): ApprovalState[] {
  return approvals.filter((approval) => !answeredHere(receipts, approvalAddress(approval)));
}

export function connectionsStillAsked(
  connections: PendingConnection[],
  receipts: readonly DecisionReceipt[]
): PendingConnection[] {
  return connections.filter((connection) => !answeredHere(receipts, connectionAddress(connection)));
}
