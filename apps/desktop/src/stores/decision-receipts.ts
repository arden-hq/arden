import type { ValueTable } from "@/lib/valueTable";
import type { ServerEvent } from "@arden-hq/protocol";
import type { SessionRuntimeSnapshot } from "@arden-hq/protocol/chat";
import { approvalFromSnapshot } from "@/domain/approval/approvalSnapshot";
import type { ApprovalState, PendingConnection } from "@/stores/activity-types";
import { SERVER_EVENT_TYPE } from "@/lib/protocolValues/events";

export type DecisionAddress =
  | {
      readonly kind: "approval";
      readonly runId: string;
      readonly toolId: string;
      readonly askedAt: string | null;
    }
  | {
      readonly kind: "connection";
      readonly runId: string;
      readonly toolId: string;
      readonly connectionId: string;
    };

export const DECISION_ADDRESS_KIND: ValueTable<DecisionAddress["kind"]> = {
  approval: "approval",
  connection: "connection"
};

export const DECISION_PHASE = { start: "start", answered: "answered", failed: "failed" } as const;
export type DecisionPhase = (typeof DECISION_PHASE)[keyof typeof DECISION_PHASE];
const DECISION_PHASES: ReadonlySet<unknown> = new Set(Object.values(DECISION_PHASE));

export function isDecisionPhase(value: unknown): value is DecisionPhase {
  return DECISION_PHASES.has(value);
}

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
  readonly sessionId: string | null;
  readonly attempt: string;
}

export interface DecisionReceipt {
  readonly address: DecisionAddress;
  readonly sessionId: string | null;
  readonly attempt: string | null;
  readonly state: DecisionReceiptState;
}

export const DECISION_RECEIPT_STATE = {
  answering: "answering",
  answered: "answered",
  reading: "reading"
} as const;
type DecisionReceiptState = (typeof DECISION_RECEIPT_STATE)[keyof typeof DECISION_RECEIPT_STATE];

export interface FreshAsks {
  readonly pendingApprovals: ApprovalState[];
  readonly pendingConnections: PendingConnection[];
  readonly listed: readonly DecisionAddress[];
}

export type FreshRead = Pick<FreshAsks, "pendingApprovals" | "pendingConnections">;

export interface DecisionRead {
  readonly read: string;
  readonly projection: string | null;
  readonly calls: readonly DecisionAddress[];
}

export function approvalAddress(
  approval: Pick<ApprovalState, "runId" | "toolId" | "askedAt">
): DecisionAddress | undefined {
  return approval.runId === null
    ? undefined
    : {
        kind: "approval",
        runId: approval.runId,
        toolId: approval.toolId,
        askedAt: approval.askedAt ?? null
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
  if ("replay" in event && event.replay) return undefined;
  if (event.type === SERVER_EVENT_TYPE.approvalNeeded)
    return approvalAddress({
      runId: event.run_id ?? null,
      toolId: event.tool_id,
      askedAt: null
    });
  if (event.type === SERVER_EVENT_TYPE.connectionNeeded)
    return connectionAddress({
      runId: event.run_id,
      toolId: event.tool_id,
      connectionId: event.connection_id
    });
  return undefined;
}

export function sameDecision(a: DecisionAddress, b: DecisionAddress): boolean {
  if (a.kind === DECISION_ADDRESS_KIND.approval && b.kind === DECISION_ADDRESS_KIND.approval)
    return (
      a.runId === b.runId &&
      a.toolId === b.toolId &&
      (a.askedAt === null || b.askedAt === null || a.askedAt === b.askedAt)
    );
  if (a.kind === DECISION_ADDRESS_KIND.connection && b.kind === DECISION_ADDRESS_KIND.connection)
    return a.runId === b.runId && a.toolId === b.toolId && a.connectionId === b.connectionId;
  return false;
}

export function sameCall(a: DecisionAddress, b: DecisionAddress): boolean {
  return a.runId === b.runId && a.toolId === b.toolId;
}

export function supersedes(receipt: DecisionReceipt, address: DecisionAddress): boolean {
  return receipt.state === DECISION_RECEIPT_STATE.reading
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
      (receipt) =>
        receipt.state === DECISION_RECEIPT_STATE.answered && sameDecision(receipt.address, address)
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
      receipt.state === DECISION_RECEIPT_STATE.answering &&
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
