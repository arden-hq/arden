import { skipToken, useQuery } from "@tanstack/react-query";
import { proposalChatId, proposalPutOffUntil, proposalSpaceId } from "@/domain/task/proposalFacts";
import {
  RESOLVED_PROPOSAL_TASK,
  TASK_PROPOSAL_ACCEPTED_IN,
  TASK_PROPOSAL_START_SPACE
} from "@arden-hq/protocol/proposals";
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
import { LOAD_PHASE, type RemoteRead } from "@/lib/data/loadView";
import { moduleState } from "@/lib/data/moduleState";
import {
  createRemoteDecisions,
  fetchLatestQuery,
  queryClient,
  readWhenServiceReady
} from "@/lib/data/queryClient";
import { userErrorText } from "@/lib/format/userErrorText";
import { after, type Cancel } from "@/lib/dom/schedule";
import { subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { useMirror } from "@/lib/react/useMirror";
import { useOnMount } from "@/lib/react/useOnMount";
import { refreshTasks } from "@/stores/tasks";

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
          (proposal.status === "offered" && proposal.revision <= conflict.revision)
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
    case "space":
      return `space:${scope.spaceId}`;
    case "chat":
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

const proposalQueryKey = (key: ProposalListKey | null) => ["proposals", key] as const;

async function readProposals(
  key: ProposalListKey,
  signal?: AbortSignal
): Promise<readonly TaskProposal[]> {
  return readWhenServiceReady(
    async () => (await fetchTaskProposals(scopeOfKey(key))).proposals,
    signal
  );
}

function fetchProposals(key: ProposalListKey): Promise<readonly TaskProposal[]> {
  return fetchLatestQuery(proposalQueryKey(key), ({ signal }) => readProposals(key, signal), {
    land: reconcileProposalConflicts
  });
}

const proposalDecisions = createRemoteDecisions<ProposalDecision>();

export function refreshSpaceProposals(spaceId: string): Promise<void> {
  const key = listKey({ place: "space", spaceId });
  return fetchProposals(key).then(
    () => undefined,
    () => undefined
  );
}

const isProposalListKey = (raw: unknown): raw is ProposalListKey =>
  typeof raw === "string" &&
  ((raw.startsWith("space:") && raw.length > "space:".length) ||
    (raw.startsWith("chat:") && raw.length > "chat:".length));

export async function resyncProposals(): Promise<boolean> {
  const queries = queryClient.getQueryCache().findAll({ queryKey: ["proposals"] });
  const keys = queries.flatMap((query) => {
    const raw = query.queryKey[1];
    return isProposalListKey(raw) ? [raw] : [];
  });
  await Promise.all(keys.map((key) => fetchProposals(key).catch(() => undefined)));
  return keys.every(
    (key) => queryClient.getQueryState(proposalQueryKey(key))?.status === "success"
  );
}

function proposalPhase(isError: boolean, isFetching: boolean, hasData: boolean) {
  if (isError) return LOAD_PHASE.error;
  if (isFetching && !hasData) return LOAD_PHASE.loading;
  return LOAD_PHASE.ready;
}

export function useSpaceProposals(spaceId: string | null): RemoteRead<readonly TaskProposal[]> {
  const key = spaceId === null ? null : listKey({ place: "space", spaceId });
  const result = useQuery(
    {
      queryKey: proposalQueryKey(key),
      queryFn: key === null ? skipToken : ({ signal }) => readProposals(key, signal),
      staleTime: 0
    },
    queryClient
  );
  useMirror(result.data, (proposals) => {
    if (proposals !== undefined) reconcileProposalConflicts(proposals);
  });
  return {
    entry:
      key === null
        ? null
        : {
            value: result.data ?? [],
            phase: proposalPhase(result.isError, result.isFetching, result.data !== undefined),
            ...(result.isError ? { error: userErrorText(result.error) } : {})
          },
    initialRead: key === null || result.isFetchedAfterMount || result.isSuccess
  };
}

type ProposalStartState = "ready" | "blocked";

export function proposalStartState(
  proposal: TaskProposal,
  conflictState: ProposalConflictState | undefined
): ProposalStartState {
  const sourceConflict =
    (conflictState?.conflict.kind === "source_changed" ||
      conflictState?.conflict.kind === "source_unavailable") &&
    proposal.revision <= conflictState.revision;
  return sourceConflict ? "blocked" : "ready";
}

export function proposalIssueMessage(
  proposal: TaskProposal,
  conflictState: ProposalConflictState | undefined
): string | undefined {
  if (
    (conflictState?.conflict.kind === "source_changed" ||
      conflictState?.conflict.kind === "source_unavailable") &&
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
        decision === "accept"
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
      if (key !== null) {
        queryClient.setQueryData<readonly TaskProposal[]>(proposalQueryKey(key), (held) =>
          held?.map((row) => (row.proposal_id === id ? receipt.proposal : row))
        );
      }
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
        if (key !== null) {
          await fetchProposals(key).catch(() => undefined);
        }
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

export type ProposalRowState =
  | "offered"
  | "starting"
  | "later"
  | "skipping"
  | "started"
  | "skipped"
  | "expired"
  | "retired";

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
  if (proposal.status === "accepted") return "started";
  if (proposal.status === "retired") return "retired";
  if (proposal.status === "rejected") return "skipped";
  if (proposal.status === "expired") return "expired";
  if (local.skipping.has(proposal.proposal_id)) return "skipping";
  if (local.settling === "reject") return "skipped";
  if (local.settling === "accept") return "starting";
  if (local.settling === "later") return "later";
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
  for (const [, proposals] of queryClient.getQueriesData<readonly TaskProposal[]>({
    queryKey: ["proposals"]
  })) {
    for (const proposal of proposals ?? []) {
      const until = putOffUntil(proposal);
      if (until > now && until < next) next = until;
    }
  }
  const held = putOffTimer();
  held.cancel?.();
  held.cancel = next === Number.POSITIVE_INFINITY ? undefined : after(next - now, readPutOffClock);
  putOffClock.setState({ now });
}

queryClient.getQueryCache().subscribe((event) => {
  if (event.query.queryKey[0] !== "proposals") return;
  if (event.type === "removed" || (event.type === "updated" && event.action.type === "success"))
    readPutOffClock();
});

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
  return state === "offered";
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
