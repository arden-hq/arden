import type { ReactNode } from "react";
import type { TaskProposal } from "@arden-hq/protocol/proposals";
import { RetirementEvidence } from "@/components/domain/ProposalRow";
import { Button } from "@/components/ui/Button";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import {
  ChoicePills,
  SettledCard,
  SettledCardPart,
  SettledCardSection
} from "@/components/ui/SettledCard";
import { ChatGroupSource } from "@/domain/chat/ChatGroupSource";
import { startedGroupMark } from "@/domain/chat/chatGroups";
import {
  proposalRetirement,
  proposalSettledAt,
  proposalSourceRun,
  proposalStartedItemId
} from "@/domain/task/proposalFacts";
import { taskTitle } from "@/domain/task/title";
import { settledClock as clock } from "@/lib/format/format";
import { OFFER_EXPIRED_NOTE, undoSkip } from "@/stores/proposals";
import { openTaskPeek } from "@/stores/tasks";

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
  const at = state === "later" ? proposal.updated_at : proposalSettledAt(proposal);
  const itemId = proposalStartedItemId(proposal);
  let actions: ReactNode = null;
  if (state === "skipping") {
    actions = (
      <Button size="sm" variant="ghost" onClick={() => undoSkip(proposal.proposal_id)}>
        Undo
      </Button>
    );
  } else if (state === "started" && itemId !== null) {
    actions = (
      <Button size="sm" variant="ghost" onClick={() => openTaskPeek(itemId)}>
        Open Task
      </Button>
    );
  }
  let chosen: string | undefined;
  if (state === "started") chosen = verb;
  else if (state === "later") chosen = "Not now";
  else if (state === "skipping" || state === "skipped") chosen = "Skip";
  const retirement = state === "retired" ? proposalRetirement(proposal) : undefined;
  return (
    <ChatGroupSource
      mark={startedGroupMark({
        runId: proposalSourceRun(proposal)?.runId ?? null,
        turnId: proposalSourceRun(proposal)?.turnId ?? null,
        at: Date.parse(proposal.created_at)
      })}
    >
      <SettledCard
        actions={actions}
        fresh={fresh}
        attributes={{ "data-proposal": proposal.proposal_id, "data-state": state }}
      >
        <SettledCardSection>
          <SettledCardPart kind="question">
            <p className="my-0 text-muted [font:var(--type-chat-detail)] [text-wrap:pretty]">
              <InlineMarkup text={`${taskTitle(proposal.text)}. ${proposal.capture.reason}`} />
              <span className="ml-2 text-muted [font:var(--type-meta)] text-[length:var(--text-metadata)] tabular-nums whitespace-nowrap">
                {clock(at ?? proposal.created_at)}
              </span>
            </p>
          </SettledCardPart>
          {state === "retired" || state === "expired" ? (
            <SettledCardPart kind="proposal-note">
              <p className="my-0 [font:var(--type-meta)] text-muted">
                {state === "expired" ? (
                  OFFER_EXPIRED_NOTE
                ) : (
                  <>
                    Already done
                    {(retirement?.evidence.length ?? 0) > 0 && " in "}
                    <RetirementEvidence evidence={retirement?.evidence ?? []} />
                  </>
                )}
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
