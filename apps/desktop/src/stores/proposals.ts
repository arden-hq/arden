import { useEffect } from "react";
import { create } from "zustand";
import {
  fetchTaskProposalReview,
  fetchTaskProposals,
  requestTaskProposalReview,
  resolveTaskProposal,
  taskProposalConflictOf,
  type ResolveTaskProposalInput,
  type TaskProposalConflict,
  type TaskProposalReview,
  type TaskProposal,
  type TaskProposalScope
} from "@/api/taskProposals";
import { invalidateHomeLetter } from "@/lib/data/homeChanges";
import {
  createRemoteCollection,
  createRemoteDecisions,
  type RemoteRead,
  type RemoteEntry
} from "@/lib/data/remoteCollection";
import { startVisiblePoll } from "@/lib/dom/visiblePoll";
import { subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { moduleState } from "@/lib/data/moduleState";
import { refreshTasks } from "@/stores/tasks";

export type ProposalDecision = ResolveTaskProposalInput["decision"];
export type ProposalReviewEntry = RemoteEntry<TaskProposalReview | null>;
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
  () => new Map<string, ReturnType<typeof setTimeout>>(),
  (timers) => {
    for (const timer of timers.values()) clearTimeout(timer);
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
    setTimeout(() => {
      skipTimers().delete(key);
      useProposalStore.setState((state) => ({ skipping: without(state.skipping, key) }));
      resolveProposal(proposal, "reject").catch(() => undefined);
    }, undoMs)
  );
}

export function undoSkip(key: string): void {
  const timer = skipTimers().get(key);
  if (timer === undefined) return;
  clearTimeout(timer);
  skipTimers().delete(key);
  useProposalStore.setState((state) => ({ skipping: without(state.skipping, key) }));
}

function without(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  if (!set.has(id)) return set;
  const next = new Set(set);
  next.delete(id);
  return next;
}

const REVIEW_POLL_MS = 1_500;
const reviewPollers = moduleState(
  () => new Map<string, () => void>(),
  (stops) => {
    for (const stop of stops.values()) stop();
  }
);
const reviewRequests = moduleState(() => new Map<string, Promise<TaskProposalReview>>());

const proposalReviews = createRemoteCollection<string, TaskProposalReview | null>({
  name: "proposal-reviews",
  keyOf: (proposalId) => proposalId,
  read: async (proposalId) => {
    try {
      const review = await fetchTaskProposalReview(proposalId);
      if (review === null) updateReviewPolling(proposalId, null);
      return review;
    } catch (error) {
      updateReviewPolling(proposalId, null);
      throw error;
    }
  },
  onReady: (review) => {
    if (review === null) return;
    updateReviewPolling(review.proposal.proposal_id, review);
    landReviewedProposal(review.proposal);
  },
  initial: null,
  refreshing: "held"
});

function updateReviewPolling(proposalId: string, review: TaskProposalReview | null): void {
  const timers = reviewPollers();
  const pending =
    review?.proposal.status === "offered" &&
    (review.state === "queued" || review.state === "running");
  const current = timers.get(proposalId);
  if (pending && current === undefined) {
    timers.set(
      proposalId,
      startVisiblePoll({
        run: () => void proposalReviews.refresh(proposalId),
        everyMs: REVIEW_POLL_MS,
        runNow: false
      })
    );
  } else if (!pending && current !== undefined) {
    current();
    timers.delete(proposalId);
  }
}

function landReviewedProposal(proposal: TaskProposal): void {
  const key = keyOfProposal(proposal);
  const held = proposalLists.get(key);
  const current = held?.value.find((row) => row.proposal_id === proposal.proposal_id);
  const staleOrSettled =
    current !== undefined &&
    (current.revision > proposal.revision ||
      (current.status !== "offered" && proposal.status === "offered"));
  const alreadyCurrent =
    current !== undefined &&
    current.revision === proposal.revision &&
    current.status === proposal.status;
  if (current !== undefined && !staleOrSettled && !alreadyCurrent) {
    proposalLists.land(
      key,
      (entry) =>
        entry && {
          ...entry,
          value: entry.value.map((row) =>
            row.proposal_id === proposal.proposal_id ? proposal : row
          )
        }
    );
  }
  useProposalStore.setState((state) => {
    const conflict = state.conflicts.get(proposal.proposal_id);
    return conflict !== undefined &&
      (proposal.status !== "offered" || proposal.revision > conflict.revision)
      ? { conflicts: withoutMap(state.conflicts, proposal.proposal_id) }
      : {};
  });
}

function landReview(review: TaskProposalReview): void {
  proposalReviews.land(review.proposal.proposal_id, () => ({ value: review, phase: "ready" }));
  updateReviewPolling(review.proposal.proposal_id, review);
  landReviewedProposal(review.proposal);
}

function readReviews(proposals: readonly TaskProposal[]): void {
  for (const proposal of proposals) {
    if (proposal.place !== "space") continue;
    if (proposal.status === "offered" || reviewPollers().has(proposal.proposal_id)) {
      void proposalReviews.refresh(proposal.proposal_id);
    } else {
      updateReviewPolling(proposal.proposal_id, null);
    }
  }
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

const HOME = "home";

function listKey(scope: TaskProposalScope): string {
  switch (scope.place) {
    case "space":
      return `space:${scope.spaceId}`;
    case "chat":
      return `chat:${scope.sessionId}`;
    case "home":
      return HOME;
  }
}

function scopeOfKey(key: string): TaskProposalScope {
  if (key.startsWith("space:")) return { place: "space", spaceId: key.slice("space:".length) };
  if (key.startsWith("chat:")) return { place: "chat", sessionId: key.slice("chat:".length) };
  return { place: "home" };
}

function keyOfProposal(proposal: TaskProposal): string {
  if (proposal.space_id !== null) return listKey({ place: "space", spaceId: proposal.space_id });
  if (proposal.chat_session_id !== null)
    return listKey({ place: "chat", sessionId: proposal.chat_session_id });
  return HOME;
}

const proposalLists = createRemoteCollection<string, readonly TaskProposal[]>({
  name: "proposals",
  keyOf: (key) => key,
  read: async (key) => {
    const proposals = (await fetchTaskProposals(scopeOfKey(key))).proposals;
    reconcileProposalConflicts(proposals);
    readReviews(proposals);
    return proposals;
  },
  initial: [],
  refreshing: "held"
});
const proposalDecisions = createRemoteDecisions<ProposalDecision>();

export function refreshSpaceProposals(spaceId: string): Promise<void> {
  return proposalLists.refresh(listKey({ place: "space", spaceId }));
}

export function refreshHomeProposals(): Promise<void> {
  return proposalLists.refresh(HOME);
}

export function resyncProposals(): Promise<boolean> {
  return proposalLists.resync();
}

export function useSpaceProposals(spaceId: string | null): RemoteRead<readonly TaskProposal[]> {
  return proposalLists.useVisitEntry(
    spaceId === null ? null : listKey({ place: "space", spaceId })
  );
}

const NO_PROPOSALS: readonly TaskProposal[] = [];

export function useHomeProposals(): readonly TaskProposal[] {
  return proposalLists.useStore((state) => state.entries.get(HOME)?.value ?? NO_PROPOSALS);
}

export function useProposalReview(proposalId: string | null): ProposalReviewEntry | null {
  return proposalReviews.useEntry(proposalId);
}

export function refreshProposalReview(proposalId: string): Promise<void> {
  return proposalReviews.refresh(proposalId);
}

export function proposalStartState(
  proposal: TaskProposal,
  conflictState: ProposalConflictState | undefined,
  reviewEntry: ProposalReviewEntry | null | undefined
): "ready" | "blocked" | "rechecking" {
  const sourceConflict =
    (conflictState?.conflict.kind === "source_changed" ||
      conflictState?.conflict.kind === "source_unavailable") &&
    proposal.revision <= conflictState.revision;
  if (reviewEntry === null || reviewEntry?.phase === "loading") return "rechecking";
  if (reviewEntry?.phase === "error") return "blocked";
  const review = reviewEntry?.value;
  if (review?.state === "queued" || review?.state === "running") return "rechecking";
  if (sourceConflict) return "blocked";
  if (review !== undefined && review !== null) {
    return proposal.revision > review.expected_revision ? "ready" : "blocked";
  }
  return "ready";
}

export function proposalIssueMessage(
  proposal: TaskProposal,
  conflictState: ProposalConflictState | undefined,
  reviewEntry: ProposalReviewEntry | null | undefined
): string | undefined {
  if (reviewEntry?.phase === "error") return "Couldn’t check this suggestion. Try again.";
  const review = reviewEntry?.value;
  if (review?.state === "queued" || review?.state === "running") return review.message;
  if (
    (conflictState?.conflict.kind === "source_changed" ||
      conflictState?.conflict.kind === "source_unavailable") &&
    proposal.revision <= conflictState.revision
  )
    return conflictState.conflict.message;
  if (review !== undefined && review !== null && proposal.revision > review.expected_revision)
    return undefined;
  return review?.message ?? conflictState?.conflict.message;
}

export function recheckProposal(proposal: TaskProposal): Promise<TaskProposalReview> {
  const id = proposal.proposal_id;
  const pending = reviewRequests().get(id);
  if (pending !== undefined) return pending;
  useProposalStore.setState((state) => ({ failed: without(state.failed, id) }));
  const request = requestTaskProposalReview(id, { expected_revision: proposal.revision })
    .then((review) => {
      landReview(review);
      return review;
    })
    .catch(async (error: unknown) => {
      const conflict = taskProposalConflictOf(error);
      if (conflict !== undefined) {
        useProposalStore.setState((state) => ({
          conflicts: new Map(state.conflicts).set(id, { revision: proposal.revision, conflict }),
          failed: without(state.failed, id)
        }));
        await proposalLists.refresh(keyOfProposal(proposal));
      } else {
        useProposalStore.setState((state) => ({ failed: new Set(state.failed).add(id) }));
      }
      throw error;
    });
  reviewRequests().set(id, request);
  const clearRequest = () => {
    if (reviewRequests().get(id) === request) reviewRequests().delete(id);
  };
  void request.then(clearRequest, clearRequest);
  return request;
}

export async function resolveProposal(
  proposal: TaskProposal,
  decision: ProposalDecision,
  options: {
    readonly sessionId?: string | null;
    readonly spaceId?: string;
  } = {}
): Promise<TaskProposal | null> {
  const id = proposal.proposal_id;
  const key = keyOfProposal(proposal);
  return proposalDecisions.run(id, decision, async (clientId) => {
    useProposalStore.setState((state) => ({
      conflicts: withoutMap(state.conflicts, id),
      failed: without(state.failed, id)
    }));
    try {
      const receipt = await resolveTaskProposal(id, {
        expected_revision: proposal.revision,
        client_id: clientId,
        decision,
        ...(options.sessionId ? { session_id: options.sessionId } : {}),
        ...(options.spaceId === undefined ? {} : { space_id: options.spaceId })
      });
      proposalLists.land(
        key,
        (held) =>
          held && {
            ...held,
            value: held.value.map((row) => (row.proposal_id === id ? receipt.proposal : row))
          }
      );
      if (receipt.task !== null) void refreshTasks({ itemId: receipt.task.item_id });
      if (proposal.place === "home") invalidateHomeLetter();
      return receipt.proposal;
    } catch (error) {
      const conflict = taskProposalConflictOf(error);
      if (conflict !== undefined) {
        useProposalStore.setState((state) => ({
          conflicts: new Map(state.conflicts).set(id, { revision: proposal.revision, conflict }),
          failed: without(state.failed, id)
        }));
        await proposalLists.refresh(key);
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
  | "held"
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
  switch (proposal.status) {
    case "held":
      return "held";
    case "accepted":
      return "started";
    case "retired":
      return "retired";
    case "rejected":
      return "skipped";
    case "expired":
      return "expired";
    case "offered":
      if (local.skipping.has(proposal.proposal_id)) return "skipping";
      if (local.settling === "reject") return "skipped";
      if (local.settling === "accept") return "starting";
      if (local.settling === "later") return "later";
      return putOffUntil(proposal) > now ? "later" : "offered";
  }
}

function putOffUntil(proposal: TaskProposal): number {
  return proposal.put_off_until === null ? 0 : Date.parse(proposal.put_off_until);
}

/** The one clock for put-off offers. It is read again whenever a list lands, when the window
 * comes back or takes focus, and by one timer at the next `put_off_until` of any held offer. */
const putOffClock = create<{ readonly now: number }>(() => ({ now: Date.now() }));
const putOffTimer = moduleState(
  () => ({ timer: undefined as ReturnType<typeof setTimeout> | undefined }),
  (held) => clearTimeout(held.timer)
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
  clearTimeout(held.timer);
  held.timer =
    next === Number.POSITIVE_INFINITY ? undefined : setTimeout(readPutOffClock, next - now);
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

/** Start, Not now and Skip take a click only while the offer waits for an answer. */
export function offerTakesChoice(state: ProposalRowState): boolean {
  return state === "offered";
}

export const OFFER_EXPIRED_NOTE = "Expired without an answer";

/** Each offer's row state; a put-off offer reads `later` until the engine's `put_off_until`. */
export function useProposalRows(proposals: readonly TaskProposal[]): readonly ProposalRowView[] {
  const skipping = useProposalStore((state) => state.skipping);
  const settling = proposalDecisions.useStore((state) => state.settling);
  const now = putOffClock((state) => state.now);
  useEffect(watchPutOffClock, []);
  return proposals.map((proposal) => ({
    proposal,
    state: proposalRowState(
      proposal,
      { skipping, settling: settling.get(proposal.proposal_id) },
      now
    )
  }));
}
