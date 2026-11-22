import { useStore } from "@/stores";
import { dockCardRoomHeight, placeDockCard } from "@/features/chat/lib/dockCardLayout";
import { GooglePermissionIssues } from "@/components/domain/GooglePermissionIssues";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from "react";
import { useReducedMotionConfig } from "motion/react";
import { useExitDeadline } from "@/lib/motion/presence";
import { MOTION } from "@/lib/motion/tokens";
import { AskBlock, type OptionKeys } from "@/components/domain/AskBlock";
import { useCardChord } from "@/features/chat/hooks/useCardChord";
import { ProposalRow } from "@/components/domain/ProposalRow";
import { TaskApproval } from "@/components/domain/TaskApproval";
import { resolveProposal, useProposalRows } from "@/stores/proposals";
import type { TaskProposal } from "@arden-hq/protocol/proposals";
import type { PlacedProposals } from "@/domain/chat/proposalPlacement";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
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

const NO_PROPOSALS: readonly PlacedProposals[] = [];

export function QuestionDock({
  sessionId,
  composer
}: {
  sessionId: string;
  composer: RefObject<HTMLFormElement | null>;
}) {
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
  useEffect(() => {
    if (!loaded) return;
    const frame = requestAnimationFrame(() => setSettled(true));
    return () => cancelAnimationFrame(frame);
  }, [loaded]);

  const [landings, setLandings] = useState(0);
  const keys = pages.map((entry) => entry.key).join("\n");
  useEffect(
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
      <EdgeScroll className="ask-dock__page" tabIndex={0} key={page.key}>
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
    case "approval":
      return <ApprovalBanner docked={{ approval: page.approval, shortcut: live }} />;
    case "task-connection":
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
    case "question":
      return <DockedAsk item={page.item} sessionId={sessionId} live={live} />;
    case "offer":
      return <DockedOffer proposal={page.proposal} state={page.state} sessionId={sessionId} />;
    case "replies":
      return <RepliesDock messageId={page.messageId} />;
  }
}

function dockLabel(page: DockPage): string {
  switch (page.kind) {
    case "replies":
      return "Replies";
    case "offer":
      return "Suggested task";
    case "approval":
    case "task-connection":
    case "question":
      return "Arden’s question";
  }
}

function useWaitingOffers(): DockPage[] {
  const groups = useChatWork((work) => work?.proposals ?? NO_PROPOSALS);
  return useProposalRows(groups.flatMap((group) => group.proposals)).flatMap(
    ({ proposal, state }): DockPage[] =>
      state === "offered" || state === "starting"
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
          void resolveProposal(proposal, "accept", {
            sessionId,
            ...(spaceId === undefined ? {} : { spaceId })
          }).catch(() => undefined)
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
  arrive: "snap" | "slide";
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
  const [risen, setRisen] = useState(arrive === "snap");
  const [snap, setSnap] = useState(arrive === "snap");
  const [settled, setSettled] = useState(arrive === "snap");
  if (!docked && settled) setSettled(false);
  const exit = useExitDeadline(docked, !docked, MOTION.base, onGone);
  const openRef = useRef(false);
  const placeRef = useRef<(() => void) | undefined>(undefined);

  useLayoutEffect(() => {
    // A chat that opens with something already docked mounts the card and
    // the composer in one commit, and React attaches the composer's ref after
    // this effect runs (refs go in tree order). Setting up then waits a
    // microtask, which still runs before the frame paints.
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

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      setRisen(true);
      setSnap(false);
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const card = cardRef.current;
    if (landings === 0 || !card) return;
    card.focus({ preventScroll: true });
  }, [landings]);

  const open = docked && risen;
  useLayoutEffect(() => {
    openRef.current = open;
  }, [open]);
  useLayoutEffect(() => {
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
