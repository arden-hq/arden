import { proposalChatId, proposalPutOffUntil, proposalSpaceId } from "@/domain/task/proposalFacts";
import {
  RESOLVED_PROPOSAL_TASK,
  TASK_PROPOSAL_ACCEPTED_IN,
  TASK_PROPOSAL_START_SPACE
} from "@arden-hq/protocol/proposals";
import { TASK_PROPOSAL_DECISION } from "@/lib/protocolValues/proposals";
import { create } from "zustand";
import {
  fetchTaskProposals,
  resolveTaskProposal,
  taskProposalConflictOf,
  type ResolveTaskProposalInput,
  type TaskProposalConflict,
  type TaskProposal,
  type TaskProposalScope
} from "@/api/taskProposals";
import {
  createRemoteCollection,
  createRemoteDecisions,
  type RemoteRead
} from "@/lib/data/remoteCollection";
import { after, type Cancel } from "@/lib/dom/schedule";
import { subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { moduleState } from "@/lib/data/moduleState";
import { refreshTasks } from "@/stores/tasks";
import { useOnMount } from "@/lib/react/useOnMount";
import {
  TASK_PROPOSAL_CONFLICT_KIND,
  TASK_PROPOSAL_PLACE,
  TASK_PROPOSAL_STATUS
} from "@/lib/protocolValues/proposals";

export type ProposalDecision = ResolveTaskProposalInput["decision"];

export interface ProposalConflictState {
  readonly revision: number;
  readonly conflict: TaskProposalConflict;
}
const PROPOSAL_SKIP_UNDO_MS = 6_000;
interface ProposalsState {
  readonly conflicts: ReadonlyMap<string, ProposalConflictState>;
  readonly skipping: ReadonlySet<string>;
  readonly failed: ReadonlySet<string>;
}
export const useProposalStore = create<ProposalsState>(() => ({
  conflicts: new Map(),
  skipping: new Set(),
  failed: new Set()
}));

const skipTimers = moduleState(
  () => new Map<string, Cancel>(),
  (timers) => {
    for (const cancel of timers.values()) cancel();
  }
);

export function putOffProposal(proposal: TaskProposal): void {
  resolveProposal(proposal, "later").catch(() => undefined);
}

export function skipProposal(proposal: TaskProposal, undoMs: number = PROPOSAL_SKIP_UNDO_MS): void {
  const key = proposal.proposal_id;
  if (skipTimers().has(key)) return;
  useProposalStore.setState((state) => ({
    skipping: new Set(state.skipping).add(key),
    failed: without(state.failed, key)
  }));
  skipTimers().set(
    key,
    after(undoMs, () => {
      skipTimers().delete(key);
      useProposalStore.setState((state) => ({ skipping: without(state.skipping, key) }));
      resolveProposal(proposal, "reject").catch(() => undefined);
    })
  );
}

export function undoSkip(key: string): void {
  const cancel = skipTimers().get(key);
  if (cancel === undefined) return;
  cancel();
  skipTimers().delete(key);
  useProposalStore.setState((state) => ({ skipping: without(state.skipping, key) }));
}

function without(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  if (!set.has(id)) return set;
  const next = new Set(set);
  next.delete(id);
  return next;
}

function reconcileProposalConflicts(proposals: readonly TaskProposal[]): void {
  const current = new Map(proposals.map((proposal) => [proposal.proposal_id, proposal]));
  useProposalStore.setState((state) => {
    const conflicts = new Map(
      [...state.conflicts].filter(([id, conflict]) => {
        const proposal = current.get(id);
        return (
          proposal === undefined ||
          (proposal.status === TASK_PROPOSAL_STATUS.offered &&
            proposal.revision <= conflict.revision)
        );
      })
    );
    return conflicts.size === state.conflicts.size ? {} : { conflicts };
  });
}

type ProposalScope = Exclude<TaskProposalScope, { readonly place: "home" }>;
type ProposalListKey = `space:${string}` | `chat:${string}`;

function listKey(scope: ProposalScope): ProposalListKey {
  switch (scope.place) {
    case TASK_PROPOSAL_PLACE.space:
      return `space:${scope.spaceId}`;
    case TASK_PROPOSAL_PLACE.chat:
      return `chat:${scope.sessionId}`;
  }
}

function scopeOfKey(key: ProposalListKey): ProposalScope {
  return key.startsWith("space:")
    ? { place: "space", spaceId: key.slice("space:".length) }
    : { place: "chat", sessionId: key.slice("chat:".length) };
}

function keyOfProposal(proposal: TaskProposal): ProposalListKey | null {
  const spaceId = proposalSpaceId(proposal);
  if (spaceId !== null) return listKey({ place: "space", spaceId });
  const sessionId = proposalChatId(proposal);
  if (sessionId !== null) return listKey({ place: "chat", sessionId });
  return null;
}

const proposalLists = createRemoteCollection<ProposalListKey, readonly TaskProposal[]>({
  name: "proposals",
  keyOf: (key) => key,
  read: async (key) => {
    const proposals = (await fetchTaskProposals(scopeOfKey(key))).proposals;
    reconcileProposalConflicts(proposals);
    return proposals;
  },
  initial: [],
  refreshing: "held"
});
const proposalDecisions = createRemoteDecisions<ProposalDecision>();

export function refreshSpaceProposals(spaceId: string): Promise<void> {
  return proposalLists.refresh(listKey({ place: "space", spaceId }));
}

export function resyncProposals(): Promise<boolean> {
  return proposalLists.resync();
}

export function useSpaceProposals(spaceId: string | null): RemoteRead<readonly TaskProposal[]> {
  return proposalLists.useVisitEntry(
    spaceId === null ? null : listKey({ place: "space", spaceId })
  );
}

export const PROPOSAL_START_STATE = {
  ready: "ready",
  blocked: "blocked"
} as const;
type ProposalStartState = (typeof PROPOSAL_START_STATE)[keyof typeof PROPOSAL_START_STATE];

export function proposalStartState(
  proposal: TaskProposal,
  conflictState: ProposalConflictState | undefined
): ProposalStartState {
  const sourceConflict =
    (conflictState?.conflict.kind === TASK_PROPOSAL_CONFLICT_KIND.sourceChanged ||
      conflictState?.conflict.kind === TASK_PROPOSAL_CONFLICT_KIND.sourceUnavailable) &&
    proposal.revision <= conflictState.revision;
  return sourceConflict ? "blocked" : "ready";
}

export function proposalIssueMessage(
  proposal: TaskProposal,
  conflictState: ProposalConflictState | undefined
): string | undefined {
  if (
    (conflictState?.conflict.kind === TASK_PROPOSAL_CONFLICT_KIND.sourceChanged ||
      conflictState?.conflict.kind === TASK_PROPOSAL_CONFLICT_KIND.sourceUnavailable) &&
    proposal.revision <= conflictState.revision
  )
    return conflictState.conflict.message;
  return conflictState?.conflict.message;
}

export async function resolveProposal(
  proposal: TaskProposal,
  decision: ProposalDecision,
  sessionId: string | null = null,
  spaceId: string | null = null
): Promise<TaskProposal | null> {
  const id = proposal.proposal_id;
  const key = keyOfProposal(proposal);
  return proposalDecisions.run(id, decision, async (clientId) => {
    useProposalStore.setState((state) => ({
      conflicts: withoutMap(state.conflicts, id),
      failed: without(state.failed, id)
    }));
    try {
      const base = { expected_revision: proposal.revision, client_id: clientId };
      const receipt = await resolveTaskProposal(
        id,
        decision === TASK_PROPOSAL_DECISION.accept
          ? {
              ...base,
              decision,
              space:
                spaceId === null
                  ? { kind: TASK_PROPOSAL_START_SPACE.proposed }
                  : { kind: TASK_PROPOSAL_START_SPACE.chosen, space_id: spaceId },
              accepted_in: sessionId
                ? { kind: TASK_PROPOSAL_ACCEPTED_IN.chat, session_id: sessionId }
                : { kind: TASK_PROPOSAL_ACCEPTED_IN.elsewhere }
            }
          : { ...base, decision }
      );
      if (key !== null)
        proposalLists.land(
          key,
          (held) =>
            held && {
              ...held,
              value: held.value.map((row) => (row.proposal_id === id ? receipt.proposal : row))
            }
        );
      if (receipt.task.kind === RESOLVED_PROPOSAL_TASK.started)
        void refreshTasks({ itemId: receipt.task.task.item_id });
      return receipt.proposal;
    } catch (error) {
      const conflict = taskProposalConflictOf(error);
      if (conflict !== undefined) {
        useProposalStore.setState((state) => ({
          conflicts: new Map(state.conflicts).set(id, { revision: proposal.revision, conflict }),
          failed: without(state.failed, id)
        }));
        if (key !== null) await proposalLists.refresh(key);
      } else {
        useProposalStore.setState((state) => ({ failed: new Set(state.failed).add(id) }));
      }
      throw error;
    }
  });
}

function withoutMap<K, V>(map: ReadonlyMap<K, V>, key: K): ReadonlyMap<K, V> {
  if (!map.has(key)) return map;
  const next = new Map(map);
  next.delete(key);
  return next;
}

export const PROPOSAL_ROW_STATE = {
  offered: "offered",
  starting: "starting",
  later: "later",
  skipping: "skipping",
  started: "started",
  skipped: "skipped",
  expired: "expired",
  retired: "retired"
} as const;
export type ProposalRowState = (typeof PROPOSAL_ROW_STATE)[keyof typeof PROPOSAL_ROW_STATE];

export interface ProposalRowView {
  readonly proposal: TaskProposal;
  readonly state: ProposalRowState;
}

function proposalRowState(
  proposal: TaskProposal,
  local: {
    readonly skipping: ReadonlySet<string>;
    readonly settling: ProposalDecision | undefined;
  },
  now: number
): ProposalRowState {
  if (proposal.status === TASK_PROPOSAL_STATUS.accepted) return "started";
  if (proposal.status === TASK_PROPOSAL_STATUS.retired) return "retired";
  if (proposal.status === TASK_PROPOSAL_STATUS.rejected) return "skipped";
  if (proposal.status === TASK_PROPOSAL_STATUS.expired) return "expired";
  if (local.skipping.has(proposal.proposal_id)) return "skipping";
  if (local.settling === TASK_PROPOSAL_DECISION.reject) return "skipped";
  if (local.settling === TASK_PROPOSAL_DECISION.accept) return "starting";
  if (local.settling === TASK_PROPOSAL_DECISION.later) return "later";
  return putOffUntil(proposal) > now ? "later" : "offered";
}

function putOffUntil(proposal: TaskProposal): number {
  const until = proposalPutOffUntil(proposal);
  return until === null ? 0 : Date.parse(until);
}

const putOffClock = create<{ readonly now: number }>(() => ({ now: Date.now() }));
const putOffTimer = moduleState(
  () => ({ cancel: undefined as Cancel | undefined }),
  (held) => held.cancel?.()
);

function readPutOffClock(): void {
  const now = Date.now();
  let next = Number.POSITIVE_INFINITY;
  for (const entry of proposalLists.useStore.getState().entries.values()) {
    for (const proposal of entry.value) {
      const until = putOffUntil(proposal);
      if (until > now && until < next) next = until;
    }
  }
  const held = putOffTimer();
  held.cancel?.();
  held.cancel = next === Number.POSITIVE_INFINITY ? undefined : after(next - now, readPutOffClock);
  putOffClock.setState({ now });
}

proposalLists.useStore.subscribe(readPutOffClock);

function watchPutOffClock(): () => void {
  const stop = subscribeWindowPresentation(readPutOffClock);
  window.addEventListener("focus", readPutOffClock);
  readPutOffClock();
  return () => {
    stop();
    window.removeEventListener("focus", readPutOffClock);
  };
}

export function offerTakesChoice(state: ProposalRowState): boolean {
  return state === PROPOSAL_ROW_STATE.offered;
}

export const OFFER_EXPIRED_NOTE = "Expired without an answer";

export function useProposalRows(proposals: readonly TaskProposal[]): readonly ProposalRowView[] {
  const skipping = useProposalStore((state) => state.skipping);
  const settling = proposalDecisions.useStore((state) => state.settling);
  const now = putOffClock((state) => state.now);
  useOnMount(watchPutOffClock);
  return proposals.map((proposal) => ({
    proposal,
    state: proposalRowState(
      proposal,
      { skipping, settling: settling.get(proposal.proposal_id) },
      now
    )
  }));
}
