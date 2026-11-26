import { useAfterFrames } from "@/lib/react/useFrames";
import { useStore } from "@/stores";
import { dockCardRoomHeight, placeDockCard } from "@/features/chat/lib/dockCardLayout";
import { GooglePermissionIssues } from "@/components/domain/GooglePermissionIssues";
import { useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { useReducedMotionConfig } from "motion/react";
import { useExitDeadline } from "@/lib/motion/presence";
import { MOTION } from "@/lib/motion/tokens";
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
import "@/features/chat/components/ask-dock.css";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useSubscription } from "@/lib/react/useSubscription";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { useLatest } from "@/lib/react/useLatest";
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
              { toolName: page.approval.tool_name, presentation: page.approval.presentation }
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

function DockCard({
  landings,
  composer,
  docked,
  arrive,
  label,
  onGone,
  pager,
  children
}: {
  landings: number;
  composer: RefObject<HTMLFormElement | null>;
  docked: boolean;
  arrive: DockCardArrive;
  label: string;
  onGone: () => void;
  pager: ReactNode;
  children: ReactNode;
}) {
  const slotRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const shadowRef = useRef<HTMLDivElement>(null);
  const gooRef = useRef<HTMLDivElement>(null);
  const filter = `ask-goo-${useId().replace(/[^a-z0-9]/gi, "")}`;
  const [height, setHeight] = useState(0);
  const [risen, setRisen] = useState(arrive === DOCK_CARD_ARRIVE.snap);
  const [snap, setSnap] = useState(arrive === DOCK_CARD_ARRIVE.snap);
  const [settled, setSettled] = useState(arrive === DOCK_CARD_ARRIVE.snap);
  if (!docked && settled) setSettled(false);
  const exit = useExitDeadline(docked, !docked, MOTION.base, onGone);
  const open = docked && risen;
  const openRef = useLatest(open);
  const placeRef = useRef<(() => void) | undefined>(undefined);

  useAfterLayout(() => {
    let teardown: (() => void) | undefined;
    let live = true;
    const begin = () => {
      const slot = slotRef.current;
      const card = cardRef.current;
      const form = composer.current;
      if (live && slot && card && form) teardown = dock(slot, card, form);
    };
    const dock = (slot: HTMLDivElement, card: HTMLElement, form: HTMLFormElement) => {
      const layers = [shadowRef.current, gooRef.current];
      const place = () => {
        if (openRef.current)
          slot.style.height = String(dockCardRoomHeight(card.getBoundingClientRect().height, true));
        setHeight(placeDockCard({ slot, card, form, layers }));
      };
      place();
      placeRef.current = place;
      const ro = new ResizeObserver(place);
      ro.observe(slot);
      ro.observe(card);
      ro.observe(form);
      const wrap = slot.parentElement;
      wrap?.setAttribute("data-ask-dock", "");
      return () => {
        placeRef.current = undefined;
        ro.disconnect();
        wrap?.removeAttribute("data-ask-dock");
      };
    };
    if (composer.current) begin();
    else queueMicrotask(begin);
    return () => {
      live = false;
      teardown?.();
    };
  }, [composer]);

  useAfterFrames(() => {
    setRisen(true);
    setSnap(false);
  }, 1);

  useFocusWhen(landings !== 0, () => cardRef.current?.focus({ preventScroll: true }), {
    restartOn: [landings]
  });

  useAfterLayout(() => {
    placeRef.current?.();
  });
  return (
    <>
      <svg className="ask-dock__defs" width="0" height="0" aria-hidden>
        <filter id={filter} x="-10%" y="-10%" width="120%" height="120%">
          <feGaussianBlur in="SourceGraphic" stdDeviation="4" />
          <feColorMatrix mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -11" />
        </filter>
      </svg>
      <div ref={shadowRef} className="ask-dock__layer ask-dock__layer--shadow" aria-hidden>
        <div />
        <div />
      </div>
      <div
        ref={gooRef}
        className="ask-dock__layer ask-dock__layer--goo"
        style={{ filter: `url(#${filter})` }}
        aria-hidden
      >
        <div />
        <div />
      </div>
      <div
        ref={slotRef}
        className="ask-dock"
        data-open={open || undefined}
        data-snap={snap || undefined}
        data-settled={settled || undefined}
        style={{ height: dockCardRoomHeight(height, open) }}
        onTransitionEnd={(event) => {
          if (event.target !== event.currentTarget) return;
          if (docked) setSettled(true);
          else exit.onExitComplete();
        }}
      >
        <section
          ref={cardRef}
          className="ask-dock__card"
          aria-label={label}
          tabIndex={-1}
          data-paged={pager ? "" : undefined}
        >
          {pager}
          {children}
        </section>
      </div>
    </>
  );
}

const DOCK_CARD_ARRIVE = { snap: "snap", slide: "slide" } as const;
type DockCardArrive = (typeof DOCK_CARD_ARRIVE)[keyof typeof DOCK_CARD_ARRIVE];
