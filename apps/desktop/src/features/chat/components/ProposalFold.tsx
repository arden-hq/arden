import { Button } from "@/components/ui/Button";
import { taskTitle } from "@/domain/task/title";
import { ChatGroupSource } from "@/domain/chat/ChatGroupSource";
import type { TaskProposal } from "@arden-hq/protocol/proposals";
import {
  ChoicePills,
  SettledCard,
  SettledCardPart,
  SettledCardSection
} from "@/components/ui/SettledCard";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { RetirementEvidence } from "@/components/domain/ProposalRow";
import { settledClock as clock } from "@/lib/format/format";
import { openTaskPeek } from "@/stores/tasks";
import { PROPOSAL_DEFER_MS, undeferProposal, undoSkip, useProposalStore } from "@/stores/proposals";
export type SettledProposalState = "started" | "later" | "skipping" | "skipped" | "retired";

export function ProposalFold({
  proposal,
  state,
  fresh
}: {
  proposal: TaskProposal;
  state: SettledProposalState;
  fresh: boolean;
}) {
  const deferredUntil = useProposalStore(
    (store) => store.deferred.get(proposal.proposal_id)?.until
  );
  const verb = proposal.owner === "worker" ? "Start" : "Add";
  const title = taskTitle(proposal.text);
  const chosen = chosenLabel(state, verb);
  const at = handledAt(proposal, state, deferredUntil);
  return (
    <ChatGroupSource
      mark={{
        runId: proposal.source_run_id,
        turnId: proposal.source_turn_id,
        at: Date.parse(proposal.created_at)
      }}
    >
      <SettledCard
        actions={foldAction({ proposal, state })}
        fresh={fresh}
        attributes={{ "data-proposal": proposal.proposal_id, "data-state": state }}
      >
        <SettledCardSection>
          <SettledCardPart kind="question">
            <p className="ask-fold__question">
              <InlineMarkup text={`${title}. ${proposal.capture.reason}`} />
              <span className="ask-fold__time">{clock(at ?? proposal.created_at)}</span>
            </p>
          </SettledCardPart>
          {state === "retired" ? (
            <SettledCardPart kind="proposal-note">
              <p className="proposal-fold__note">
                Already done
                {(proposal.retirement?.evidence.length ?? 0) > 0 && " in "}
                <RetirementEvidence evidence={proposal.retirement?.evidence ?? []} />
              </p>
            </SettledCardPart>
          ) : (
            <ChoicePills
              pills={[verb, "Not now", "Skip"].map((label) => ({
                label,
                chosen: label === chosen
              }))}
            />
          )}
        </SettledCardSection>
      </SettledCard>
    </ChatGroupSource>
  );
}

function foldAction({ proposal, state }: { proposal: TaskProposal; state: SettledProposalState }) {
  const itemId = proposal.item_id;
  switch (state) {
    case "later":
      return (
        <Button size="sm" variant="ghost" onClick={() => undeferProposal(proposal.proposal_id)}>
          Bring it back
        </Button>
      );
    case "skipping":
      return (
        <Button size="sm" variant="ghost" onClick={() => undoSkip(proposal.proposal_id)}>
          Undo
        </Button>
      );
    case "started":
      if (itemId === null) return null;
      return (
        <Button size="sm" variant="ghost" onClick={() => openTaskPeek(itemId)}>
          Open Task
        </Button>
      );
    case "skipped":
    case "retired":
      return null;
  }
}

function chosenLabel(state: SettledProposalState, verb: "Start" | "Add"): string | undefined {
  switch (state) {
    case "started":
      return verb;
    case "later":
      return "Not now";
    case "skipping":
    case "skipped":
      return "Skip";
    case "retired":
      return undefined;
  }
}

function handledAt(
  proposal: TaskProposal,
  state: SettledProposalState,
  deferredUntil: number | undefined
): string | number | undefined {
  if (state !== "later") return proposal.settled_at ?? undefined;
  return deferredUntil === undefined ? undefined : deferredUntil - PROPOSAL_DEFER_MS;
}
