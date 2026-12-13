import { runApprovalPresentation } from "@/domain/approval/approvalFields";
import { useAfterFrames } from "@/lib/react/useFrames";
import { useStore } from "@/stores";
import { GooglePermissionIssues } from "@/components/domain/GooglePermissionIssues";
import { useState } from "react";
import { useReducedMotionConfig } from "motion/react";
import { AskBlock, type OptionKeys } from "@/components/domain/AskBlock";
import { useCardChord } from "@/features/chat/hooks/useCardChord";
import { TaskApproval } from "@/components/domain/TaskApproval";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { subscribeDockLanding, type DrawnQuestion } from "@/lib/navigation/chatLanding";
import { useChatWork } from "./chatQuestionHooks";
import { useWaitingPages, type DockPage } from "./chatApprovals";
import { ForeignSource } from "./ChatQuestions";
import { MailDraft } from "./MailDraft";
import { ApprovalBanner } from "./ApprovalBanner";
import { Pager } from "@/components/ui/Pager";
import { DockCard } from "@/components/layout/DockCard";
import { useSubscription } from "@/lib/react/useSubscription";
import { writeChatDock } from "@/features/chat/lib/messageShared";

export function QuestionDock({ sessionId }: { sessionId: string }): React.JSX.Element | null {
  const pages = useWaitingPages(sessionId);
  const focusedApproval = useStore((s) => s.focusedApproval);
  const loaded = useChatWork((work) => work?.questionsLoaded ?? false);
  const reducedMotion = useReducedMotionConfig() ?? false;

  const [place, setPlace] = useState<{
    key: string | undefined;
    index: number;
    focus: typeof focusedApproval;
  }>({ key: undefined, index: 0, focus: focusedApproval });
  if (place.focus !== focusedApproval) {
    setPlace({
      key:
        focusedApproval === null
          ? place.key
          : pages.find(
              (page) =>
                page.kind === "approval" &&
                page.approval.runId === focusedApproval.runId &&
                page.approval.toolId === focusedApproval.toolId
            )?.key,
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
      docked={shown !== undefined}
      arrive={settled ? "slide" : "snap"}
      label={page.kind === "mail" ? "Email drafts" : "Arden’s question"}
      onGone={() => setHeld(undefined)}
      onRoom={writeChatDock}
      pager={pager}
    >
      <EdgeScroll look="dockPage" tabIndex={0} key={page.key}>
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
    case "mail":
      return <MailDraft card={page.card} sessionId={sessionId} live={live} />;
    case "approval":
      return <ApprovalBanner docked={{ approval: page.approval, shortcut: live }} />;
    case "task-connection":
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
    case "question":
      return <DockedAsk item={page.item} sessionId={sessionId} live={live} />;
  }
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
