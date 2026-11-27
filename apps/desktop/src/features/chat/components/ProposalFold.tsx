import {
  proposalRetirement,
  proposalSettledAt,
  proposalSourceRun,
  proposalStartedItemId
} from "@/domain/task/proposalFacts";
import { startedGroupMark } from "@/domain/chat/chatGroups";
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
import { OFFER_EXPIRED_NOTE, undoSkip } from "@/stores/proposals";
export type SettledProposalState =
  | "started"
  | "later"
  | "skipping"
  | "skipped"
  | "expired"
  | "retired";

export function ProposalFold({
  proposal,
  state,
  fresh
}: {
  proposal: TaskProposal;
  state: SettledProposalState;
  fresh: boolean;
}): React.JSX.Element {
  const verb = proposal.owner === "worker" ? "Start" : "Add";
  const title = taskTitle(proposal.text);
  const at = state === "later" ? proposal.updated_at : proposalSettledAt(proposal);
  return (
    <ChatGroupSource
      mark={startedGroupMark({
        runId: proposalSourceRun(proposal)?.runId ?? null,
        turnId: proposalSourceRun(proposal)?.turnId ?? null,
        at: Date.parse(proposal.created_at)
      })}
    >
      <SettledCard
        actions={foldAction({ proposal, state })}
        fresh={fresh}
        attributes={{ "data-proposal": proposal.proposal_id, "data-state": state }}
      >
        <SettledCardSection>
          <SettledCardPart kind="question">
            <p className="my-0 text-muted [font:var(--type-chat-detail)] [text-wrap:pretty]">
              <InlineMarkup text={`${title}. ${proposal.capture.reason}`} />
              <span className="ml-2 text-muted [font:var(--type-meta)] text-[length:var(--text-metadata)] tabular-nums whitespace-nowrap">
                {clock(at ?? proposal.created_at)}
              </span>
            </p>
          </SettledCardPart>
          <FoldOutcome proposal={proposal} state={state} verb={verb} />
        </SettledCardSection>
      </SettledCard>
    </ChatGroupSource>
  );
}

function FoldOutcome({
  proposal,
  state,
  verb
}: {
  proposal: TaskProposal;
  state: SettledProposalState;
  verb: "Start" | "Add";
}) {
  switch (state) {
    case "retired":
      return (
        <SettledCardPart kind="proposal-note">
          <p className="my-0 [font:var(--type-meta)] text-muted">
            Already done
            {(proposalRetirement(proposal)?.evidence.length ?? 0) > 0 && " in "}
            <RetirementEvidence evidence={proposalRetirement(proposal)?.evidence ?? []} />
          </p>
        </SettledCardPart>
      );
    case "expired":
      return (
        <SettledCardPart kind="proposal-note">
          <p className="my-0 [font:var(--type-meta)] text-muted">{OFFER_EXPIRED_NOTE}</p>
        </SettledCardPart>
      );
    case "started":
    case "later":
    case "skipping":
    case "skipped": {
      const chosen = chosenLabel(state, verb);
      return (
        <ChoicePills
          pills={[verb, "Not now", "Skip"].map((label) => ({ label, chosen: label === chosen }))}
        />
      );
    }
  }
}

function foldAction({ proposal, state }: { proposal: TaskProposal; state: SettledProposalState }) {
  const itemId = proposalStartedItemId(proposal);
  switch (state) {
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
    case "later":
    case "skipped":
    case "expired":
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
    case "expired":
    case "retired":
      return undefined;
  }
}
