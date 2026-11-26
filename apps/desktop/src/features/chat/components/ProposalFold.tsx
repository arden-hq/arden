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
import { SPACE_TASK_OWNER } from "@/lib/protocolValues/spaces";
const SETTLED_PROPOSAL_STATE = {
  started: "started",
  later: "later",
  skipping: "skipping",
  skipped: "skipped",
  expired: "expired",
  retired: "retired"
} as const;
export type SettledProposalState =
  (typeof SETTLED_PROPOSAL_STATE)[keyof typeof SETTLED_PROPOSAL_STATE];

export function ProposalFold({
  proposal,
  state,
  fresh
}: {
  proposal: TaskProposal;
  state: SettledProposalState;
  fresh: boolean;
}): React.JSX.Element {
  const verb = proposal.owner === SPACE_TASK_OWNER.worker ? "Start" : "Add";
  const title = taskTitle(proposal.text);
  const at =
    state === SETTLED_PROPOSAL_STATE.later ? proposal.updated_at : proposalSettledAt(proposal);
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
            <p className="ask-fold__question">
              <InlineMarkup text={`${title}. ${proposal.capture.reason}`} />
              <span className="ask-fold__time">{clock(at ?? proposal.created_at)}</span>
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
    case SETTLED_PROPOSAL_STATE.retired:
      return (
        <SettledCardPart kind="proposal-note">
          <p className="proposal-fold__note">
            Already done
            {(proposalRetirement(proposal)?.evidence.length ?? 0) > 0 && " in "}
            <RetirementEvidence evidence={proposalRetirement(proposal)?.evidence ?? []} />
          </p>
        </SettledCardPart>
      );
    case SETTLED_PROPOSAL_STATE.expired:
      return (
        <SettledCardPart kind="proposal-note">
          <p className="proposal-fold__note">{OFFER_EXPIRED_NOTE}</p>
        </SettledCardPart>
      );
    case SETTLED_PROPOSAL_STATE.started:
    case SETTLED_PROPOSAL_STATE.later:
    case SETTLED_PROPOSAL_STATE.skipping:
    case SETTLED_PROPOSAL_STATE.skipped: {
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
    case SETTLED_PROPOSAL_STATE.skipping:
      return (
        <Button size="sm" variant="ghost" onClick={() => undoSkip(proposal.proposal_id)}>
          Undo
        </Button>
      );
    case SETTLED_PROPOSAL_STATE.started:
      if (itemId === null) return null;
      return (
        <Button size="sm" variant="ghost" onClick={() => openTaskPeek(itemId)}>
          Open Task
        </Button>
      );
    case SETTLED_PROPOSAL_STATE.later:
    case SETTLED_PROPOSAL_STATE.skipped:
    case SETTLED_PROPOSAL_STATE.expired:
    case SETTLED_PROPOSAL_STATE.retired:
      return null;
  }
}

function chosenLabel(state: SettledProposalState, verb: "Start" | "Add"): string | undefined {
  switch (state) {
    case SETTLED_PROPOSAL_STATE.started:
      return verb;
    case SETTLED_PROPOSAL_STATE.later:
      return "Not now";
    case SETTLED_PROPOSAL_STATE.skipping:
    case SETTLED_PROPOSAL_STATE.skipped:
      return "Skip";
    case SETTLED_PROPOSAL_STATE.expired:
    case SETTLED_PROPOSAL_STATE.retired:
      return undefined;
  }
}
