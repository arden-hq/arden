import type { ApprovalAddress } from "@/domain/approval/approvalSnapshot";
import {
  answeredHere,
  answering,
  approvalAddress,
  connectionAddress,
  sameCall,
  sameDecision,
  supersedes,
  withoutReceipt,
  type DecisionAddress,
  type DecisionAttempt,
  type DecisionRead,
  type DecisionReceipt,
  type FreshAsks,
  type FreshRead,
  DECISION_RECEIPT_STATE,
  DECISION_ADDRESS_KIND
} from "@/stores/decision-receipts";
import { type ApprovalState, type PendingConnection } from "@/stores/activity-types";
import { type State } from "@/stores/types";
import { type RunLifecyclePatch, focusedApprovalPending } from "@/stores/run-lifecycle";

const ASK_FIRST = "first";

export function reduceApprovalRequested(
  state: State,
  approval: ApprovalState,
  replay: boolean
): RunLifecyclePatch {
  const address = approvalAddress(approval);
  if (replay && answeredHere(state.decisionReceipts, address)) return {};
  const pendingApprovals = state.pendingApprovals.filter(
    (item) => item.toolId !== approval.toolId || item.runId !== approval.runId
  );
  pendingApprovals.push(approval);
  return { pendingApprovals };
}

export function reduceApprovalResolved(state: State, address: ApprovalAddress): RunLifecyclePatch {
  const resolved = { kind: "approval", askedAt: null, ...address } as const;
  return {
    ...withoutApproval(state, resolved),
    decisionReceipts: withoutReceipt(state.decisionReceipts, resolved)
  };
}

export function reduceConnectionRequested(
  state: State,
  connection: PendingConnection,
  replay: boolean
): RunLifecyclePatch {
  const address = connectionAddress(connection);
  if (replay && answeredHere(state.decisionReceipts, address)) return {};
  const pendingConnections = [
    ...state.pendingConnections.filter((item) => !sameDecision(connectionAddress(item), address)),
    connection
  ];
  return { pendingConnections };
}

export function reduceConnectionResolved(
  state: State,
  address: DecisionAddress
): RunLifecyclePatch {
  return {
    ...withoutConnections(state, address, sameDecision),
    decisionReceipts: withoutReceipt(state.decisionReceipts, address)
  };
}

function withoutConnections(
  state: State,
  address: DecisionAddress,
  same: (shown: DecisionAddress, address: DecisionAddress) => boolean
): RunLifecyclePatch {
  return {
    pendingConnections: state.pendingConnections.filter(
      (item) => !same(connectionAddress(item), address)
    )
  };
}

export function reduceDecisionStarted(
  state: State,
  { address, sessionId, attempt }: DecisionAttempt
): RunLifecyclePatch {
  return {
    decisionReceipts: [
      ...state.decisionReceipts.filter(
        (receipt) =>
          receipt.state === DECISION_RECEIPT_STATE.answering || !supersedes(receipt, address)
      ),
      { address, sessionId: sessionId ?? sessionOf(state, address), attempt, state: "answering" }
    ]
  };
}

export function reduceDecisionFailed(
  state: State,
  { address, attempt }: DecisionAttempt
): RunLifecyclePatch {
  const receipt = answering(state.decisionReceipts, address, attempt);
  return receipt === undefined
    ? {}
    : { decisionReceipts: state.decisionReceipts.filter((item) => item !== receipt) };
}

export function reduceDecisionAnswered(
  state: State,
  { address, attempt }: DecisionAttempt
): RunLifecyclePatch {
  const receipt = answering(state.decisionReceipts, address, attempt);
  return receipt === undefined ? {} : settled(state, { ...receipt, state: "answered" });
}

export function reduceAskHeard(
  state: State,
  address: DecisionAddress | undefined
): RunLifecyclePatch {
  return { decisionReceipts: withoutReceipt(state.decisionReceipts, address) };
}

export function reduceAnsweredForgotten(
  state: State,
  sessionId: string,
  { listed, ...asks }: FreshAsks
): RunLifecyclePatch {
  const stale = (receipt: DecisionReceipt) =>
    receipt.sessionId === sessionId || listed.some((address) => supersedes(receipt, address));
  const cached = state.sessionCache.get(sessionId);
  const sessionCache =
    cached === undefined || state.currentSessionId === sessionId
      ? state.sessionCache
      : new Map(state.sessionCache).set(sessionId, { ...cached, ...asks });
  return {
    sessionCache,
    decisionReceipts: state.decisionReceipts.filter((receipt) => !stale(receipt))
  };
}

export function reduceReadStarted(
  state: State,
  { read, projection, calls }: DecisionRead
): RunLifecyclePatch {
  return {
    decisionReceipts: [
      ...state.decisionReceipts,
      ...calls.map((address): DecisionReceipt => ({
        address,
        sessionId: projection,
        attempt: read,
        state: "reading"
      }))
    ]
  };
}

export function reduceReadSettled(
  state: State,
  read: string,
  fresh: FreshRead | undefined
): RunLifecyclePatch {
  const reading = (receipt: DecisionReceipt) =>
    receipt.state === DECISION_RECEIPT_STATE.reading && receipt.attempt === read;
  const calls = state.decisionReceipts.filter(reading).map((receipt) => receipt.address);
  const started = state.decisionReceipts.findIndex(reading);
  const olderRead = (receipt: DecisionReceipt, index: number) =>
    fresh !== undefined &&
    receipt.state === DECISION_RECEIPT_STATE.reading &&
    index < started &&
    calls.some((call) => sameCall(call, receipt.address));
  const done: RunLifecyclePatch = {
    decisionReceipts: state.decisionReceipts.filter(
      (receipt, index) => !reading(receipt) && !olderRead(receipt, index)
    )
  };
  if (fresh === undefined) return done;
  return calls.reduce<RunLifecyclePatch>(
    (patch, call) => ({ ...patch, ...readCall({ ...state, ...patch }, call, fresh) }),
    done
  );
}

function readCall(state: State, call: DecisionAddress, fresh: FreshRead): RunLifecyclePatch {
  const approvals = fresh.pendingApprovals.filter(
    (card) => card.runId === call.runId && card.toolId === call.toolId
  );
  const connections = fresh.pendingConnections.filter((card) =>
    sameCall(connectionAddress(card), call)
  );
  let patch: RunLifecyclePatch = {
    ...(approvals.length > 0 ? {} : withoutApproval(state, call)),
    ...(connections.length > 0 ? {} : withoutConnections(state, call, sameCall))
  };
  for (const card of approvals) {
    const current = { ...state, ...patch };
    const address = approvalAddress(card);
    if (address === undefined) continue;
    const decisionReceipts = withoutUnnamedAttempts(current.decisionReceipts, address);
    patch = {
      ...patch,
      decisionReceipts,
      ...(answeredHere(decisionReceipts, address)
        ? {}
        : {
            pendingApprovals: placed(
              current.pendingApprovals,
              card,
              (shown) => shown.runId === card.runId && shown.toolId === card.toolId
            )
          })
    };
  }
  for (const card of connections) {
    const current = { ...state, ...patch };
    const address = connectionAddress(card);
    const decisionReceipts = withoutUnnamedAttempts(current.decisionReceipts, address);
    patch = {
      ...patch,
      decisionReceipts,
      ...(answeredHere(decisionReceipts, address)
        ? {}
        : {
            pendingConnections: placed(
              current.pendingConnections,
              card,
              (shown) => sameDecision(connectionAddress(shown), address),
              "first"
            )
          })
    };
  }
  return patch;
}

function withoutUnnamedAttempts(
  receipts: readonly DecisionReceipt[],
  listed: DecisionAddress
): readonly DecisionReceipt[] {
  const named = (address: DecisionAddress) =>
    address.kind === DECISION_ADDRESS_KIND.approval && address.askedAt !== null;
  return receipts.filter(
    (receipt) =>
      receipt.state !== DECISION_RECEIPT_STATE.answering ||
      !sameDecision(receipt.address, listed) ||
      (named(receipt.address) && named(listed))
  );
}

function placed<T>(
  shown: readonly T[],
  card: T,
  same: (item: T) => boolean,
  where: "first" | "last" = "last"
): T[] {
  if (shown.some(same)) return shown.map((item) => (same(item) ? card : item));
  return where === ASK_FIRST ? [card, ...shown] : [...shown, card];
}

function settled(state: State, receipt: DecisionReceipt): RunLifecyclePatch {
  const decisionReceipts = [...withoutReceipt(state.decisionReceipts, receipt.address), receipt];
  return receipt.address.kind === DECISION_ADDRESS_KIND.approval
    ? { ...withoutApproval(state, receipt.address), decisionReceipts }
    : { ...reduceConnectionResolved(state, receipt.address), decisionReceipts };
}

function asksFor(approval: ApprovalState, address: DecisionAddress): boolean {
  const own = approvalAddress(approval);
  return own !== undefined && sameDecision(own, address);
}

function sessionOf(state: State, address: DecisionAddress): string | null {
  const asks = (view: Pick<State, "pendingApprovals" | "pendingConnections">) =>
    address.kind === DECISION_ADDRESS_KIND.approval
      ? (view.pendingApprovals.find((approval) => asksFor(approval, address))?.sessionId ?? null)
      : (view.pendingConnections.find((connection) =>
          sameDecision(connectionAddress(connection), address)
        )?.sessionId ?? null);
  const current = asks(state);
  if (current !== null) return current;
  for (const [cachedSessionId, view] of state.sessionCache)
    if (asks(view) !== null) return cachedSessionId;
  return null;
}

function withoutApproval(state: State, address: DecisionAddress): RunLifecyclePatch {
  const pendingApprovals = state.pendingApprovals.filter((approval) => !asksFor(approval, address));
  const focused = focusedApprovalPending(state, pendingApprovals);
  return {
    pendingApprovals,
    focusedApproval: focused ? state.focusedApproval : null
  };
}
