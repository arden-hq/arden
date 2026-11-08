import { isWindowPresented, subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { useEffect, useState } from "react";
import type { HomeEvidence, HomeLetterBody } from "@arden-hq/protocol/runs";
import type { TaskProposal } from "@arden-hq/protocol/proposals";
import { useStore } from "@/stores";
import { subscribeHomeChanges } from "@/lib/data/homeChanges";
import {
  proposalDecisions,
  proposalRowState,
  refreshHomeProposals,
  resolveProposal,
  useHomeProposals,
  useProposalStore,
  type ProposalRowState
} from "@/stores/proposals";

type LetterSegment = HomeLetterBody["paragraphs"][number][number];

export function useHomeProposalsRead(): void {
  const connected = useStore((state) => state.connected);
  useEffect(() => {
    if (!connected) return;
    const read = () => {
      if (isWindowPresented()) void refreshHomeProposals();
    };
    const unsubscribe = subscribeHomeChanges(read);
    window.addEventListener("focus", read);
    const stopPresentation = subscribeWindowPresentation(read);
    read();
    return () => {
      unsubscribe();
      window.removeEventListener("focus", read);
      stopPresentation();
    };
  }, [connected]);
}

export function useHomeProposalRows(): ReadonlyArray<{
  readonly proposal: TaskProposal;
  readonly state: ProposalRowState;
}> {
  const proposals = useHomeProposals();
  const deferred = useProposalStore((state) => state.deferred);
  const skipping = useProposalStore((state) => state.skipping);
  const settling = proposalDecisions.useStore((state) => state.settling);
  return proposals.map((proposal) => ({
    proposal,
    state: proposalRowState(proposal, {
      deferred,
      skipping,
      settling: settling.get(proposal.proposal_id)
    })
  }));
}

export function useTodayOffers(cited: ReadonlySet<string>): ReadonlyArray<{
  readonly proposal: TaskProposal;
  readonly state: ProposalRowState;
}> {
  const rows = useHomeProposalRows();
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  const open = rows.filter(
    (row) =>
      (row.state === "offered" || row.state === "starting") && !cited.has(row.proposal.proposal_id)
  );
  const fresh = open.filter((row) => !seen.has(row.proposal.proposal_id));
  if (fresh.length > 0)
    setSeen(new Set([...seen, ...fresh.map((row) => row.proposal.proposal_id)]));
  return rows.filter(
    (row) =>
      row.state !== "held" &&
      !cited.has(row.proposal.proposal_id) &&
      (seen.has(row.proposal.proposal_id) || row.state === "offered" || row.state === "starting")
  );
}

export function segmentOfferId(
  segment: LetterSegment,
  sources: ReadonlyMap<string, HomeEvidence>
): string | undefined {
  if (segment.href || segment.source_id === null) return undefined;
  const source = sources.get(segment.source_id);
  return source?.kind === "offer" ? source.offer.offer_id : undefined;
}

export function offerSignals(state: ProposalRowState | undefined): boolean {
  return state === "offered" || state === "starting";
}

export function useSignalPhase(signal: boolean): "plain" | "lit" | "done" {
  const [lit, setLit] = useState(signal);
  if (signal && !lit) setLit(true);
  if (signal) return "lit";
  return lit ? "done" : "plain";
}

export function startHomeProposal(
  proposal: TaskProposal,
  spaceId: string | undefined
): Promise<string | null> {
  return resolveProposal(proposal, "accept", spaceId === undefined ? {} : { spaceId }).then(
    () => null,
    () =>
      useProposalStore.getState().conflicts.get(proposal.proposal_id)?.conflict.message ??
      "Couldn’t save that. Try again."
  );
}
