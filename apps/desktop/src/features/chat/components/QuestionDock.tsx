import { runApprovalPresentation } from "@/domain/approval/approvalFields";
import { useAfterFrames } from "@/lib/react/useFrames";
import { useStore } from "@/stores";
import { GooglePermissionIssues } from "@/components/domain/GooglePermissionIssues";
import { useState, type RefObject } from "react";
import { useReducedMotionConfig } from "motion/react";
import { AskBlock, type OptionKeys } from "@/components/domain/AskBlock";
import { useCardChord } from "@/features/chat/hooks/useCardChord";
import { ProposalRow } from "@/components/domain/ProposalRow";
import { TaskApproval } from "@/components/domain/TaskApproval";
import { resolveProposal, useProposalRows, PROPOSAL_ROW_STATE } from "@/stores/proposals";
import type { TaskProposal } from "@arden-hq/protocol/proposals";
import type { PlacedProposals } from "@/domain/chat/proposalPlacement";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { EDGE_SCROLL_LOOK } from "@/components/ui/EdgeScrollValues";
import { CardHead } from "@/components/ui/CardParts";
import { formatPastInWords } from "@/lib/format/format";
import { subscribeDockLanding, type DrawnQuestion } from "@/lib/navigation/chatLanding";
import { useChatWork } from "./chatQuestionHooks";
import { useWaitingPages, type DockPage } from "./dockPages";
import { ForeignSource } from "./ChatQuestions";
import { ApprovalBanner } from "./ApprovalBanner";
import { Pager } from "@/components/ui/Pager";
import { useOpenRepliesIn } from "@/stores/reply-index";
import { RepliesDock } from "./MessageReplies";
import { DockCard } from "@/components/layout/DockCard";
import "@/features/chat/components/ask-dock.css";
import { useSubscription } from "@/lib/react/useSubscription";
import { DOCK_PAGE_KIND } from "@/features/chat/components/dockPages";

const NO_PROPOSALS: readonly PlacedProposals[] = [];

export function QuestionDock({
  sessionId,
  composer
}: {
  sessionId: string;
  composer: RefObject<HTMLFormElement | null>;
}): React.JSX.Element | null {
  const waiting = useWaitingPages();
  const focusedApproval = useStore((s) => s.focusedApproval);
  const loaded = useChatWork((work) => work?.questionsLoaded ?? false);
  const offers = useWaitingOffers();
  const repliesId = useOpenRepliesIn(sessionId);
  const reducedMotion = useReducedMotionConfig() ?? false;
  const repliesKey = repliesId === null ? undefined : `replies:${repliesId}`;
  const replies: DockPage[] =
    repliesId === null || repliesKey === undefined
      ? []
      : [{ kind: "replies", key: repliesKey, messageId: repliesId }];
  const pages = [...replies, ...(waiting.length > 0 ? waiting : offers)];

  const [place, setPlace] = useState<{
    key: string | undefined;
    index: number;
    focus: typeof focusedApproval;
  }>({ key: undefined, index: 0, focus: focusedApproval });
  const [shownReplies, setShownReplies] = useState(repliesKey);
  if (shownReplies !== repliesKey) {
    setShownReplies(repliesKey);
    if (repliesKey !== undefined) setPlace({ key: repliesKey, index: 0, focus: focusedApproval });
  }
  if (place.focus !== focusedApproval) {
    setPlace({
      key:
        focusedApproval === null
          ? place.key
          : `approval:${focusedApproval.runId}:${focusedApproval.toolId}`,
      index: focusedApproval === null ? place.index : 0,
      focus: focusedApproval
    });
  }
  const found = pages.findIndex((page) => page.key === place.key);
  const index = found >= 0 ? found : Math.min(place.index, pages.length - 1);
  const shown = pages[index];
  const [held, setHeld] = useState<DockPage | undefined>(shown);
  if (shown !== undefined && shown.key !== held?.key) setHeld(shown);
  if (shown === undefined && held !== undefined && reducedMotion) setHeld(undefined);
  const page = shown ?? held;

  const [settled, setSettled] = useState(false);
  useAfterFrames(() => setSettled(true), loaded ? 1 : null);

  const [landings, setLandings] = useState(0);
  const keys = pages.map((entry) => entry.key).join("\n");
  useSubscription(
    () =>
      subscribeDockLanding((questionId) => {
        const at = keys.split("\n").indexOf(questionId);
        if (at < 0) return;
        setPlace({ key: questionId, index: at, focus: focusedApproval });
        setLandings((count) => count + 1);
      }),
    [keys, focusedApproval]
  );

  if (page === undefined) return null;
  const total = pages.length;
  const turn = (step: number) => {
    const at = (index + step + total) % total;
    setPlace({ key: pages[at]?.key, index: at, focus: focusedApproval });
  };
  const pager = total > 1 ? <Pager index={index} total={total} onTurn={turn} /> : undefined;

  return (
    <DockCard
      landings={landings}
      composer={composer}
      docked={shown !== undefined}
      arrive={settled ? "slide" : "snap"}
      label={dockLabel(page)}
      onGone={() => setHeld(undefined)}
      pager={pager}
    >
      <EdgeScroll look={EDGE_SCROLL_LOOK.dockPage} tabIndex={0} key={page.key}>
        <DockedPage page={page} sessionId={sessionId} live={shown?.key === page.key} />
      </EdgeScroll>
    </DockCard>
  );
}

function DockedPage({
  page,
  sessionId,
  live
}: {
  page: DockPage;
  sessionId: string;
  live: boolean;
}) {
  const mutable = useChatWork((work) => work?.mutable ?? false);
  switch (page.kind) {
    case DOCK_PAGE_KIND.approval:
      return <ApprovalBanner docked={{ approval: page.approval, shortcut: live }} />;
    case DOCK_PAGE_KIND.taskConnection:
      return (
        <>
          <GooglePermissionIssues
            approvals={[
              {
                toolName: page.approval.tool_name,
                presentation: runApprovalPresentation(page.approval)
              }
            ]}
            mutable={mutable}
          />
          <TaskApproval approval={page.approval} mutable={mutable} />
        </>
      );
    case DOCK_PAGE_KIND.question:
      return <DockedAsk item={page.item} sessionId={sessionId} live={live} />;
    case DOCK_PAGE_KIND.offer:
      return <DockedOffer proposal={page.proposal} state={page.state} sessionId={sessionId} />;
    case DOCK_PAGE_KIND.replies:
      return <RepliesDock messageId={page.messageId} />;
  }
}

function dockLabel(page: DockPage): string {
  switch (page.kind) {
    case DOCK_PAGE_KIND.replies:
      return "Replies";
    case DOCK_PAGE_KIND.offer:
      return "Suggested task";
    case DOCK_PAGE_KIND.approval:
    case DOCK_PAGE_KIND.taskConnection:
    case DOCK_PAGE_KIND.question:
      return "Arden’s question";
  }
}

function useWaitingOffers(): DockPage[] {
  const groups = useChatWork((work) => work?.proposals ?? NO_PROPOSALS);
  return useProposalRows(groups.flatMap((group) => group.proposals)).flatMap(
    ({ proposal, state }): DockPage[] =>
      state === PROPOSAL_ROW_STATE.offered || state === PROPOSAL_ROW_STATE.starting
        ? [{ kind: "offer", key: `proposal:${proposal.proposal_id}`, proposal, state }]
        : []
  );
}

function DockedOffer({
  proposal,
  state,
  sessionId
}: {
  proposal: TaskProposal;
  state: "offered" | "starting";
  sessionId: string;
}) {
  const mutable = useChatWork((work) => work?.proposalsMutable ?? false);
  return (
    <div className="ask-dock__offer" data-column="card">
      <CardHead source="Suggested task" when={formatPastInWords(proposal.created_at)} />
      <ProposalRow
        proposal={proposal}
        state={state}
        mutable={mutable}
        onStart={(spaceId) =>
          void resolveProposal(proposal, "accept", sessionId, spaceId ?? null).catch(
            () => undefined
          )
        }
      />
    </div>
  );
}

const QUESTION_OPTION_KEYS: OptionKeys = ({ questionId, answer, fire }) => {
  useCardChord("question", questionId, answer, fire);
  return null;
};

function DockedAsk({
  item,
  sessionId,
  live
}: {
  item: DrawnQuestion;
  sessionId: string;
  live: boolean;
}) {
  const continuity = useChatWork((work) => work !== null && work.spaceId !== null);
  const mutable = useChatWork((work) => work?.questionsReady ?? false);
  const quiet = useChatWork((work) => work?.quiet ?? false);
  return (
    <AskBlock
      question={item.question}
      task={null}
      mutable={mutable}
      continuity={continuity}
      offer={quiet}
      source={item.foreign ? <ForeignSource question={item.question} /> : undefined}
      composer={sessionId}
      optionKeys={live ? QUESTION_OPTION_KEYS : undefined}
    />
  );
}
