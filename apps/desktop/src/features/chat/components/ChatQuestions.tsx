import { nameText, spaceIdOf, type SessionName } from "@arden-hq/protocol/sessions";
import { QUESTION_PART, RUN_TASK_BINDING } from "@arden-hq/protocol/runs";
import { questionOptions } from "@/api/questions";
import { RUN_QUESTION_STATE } from "@arden-hq/protocol/runs";
import { RUN_ORIGIN_KIND, RUN_QUESTION_STATUS } from "@/lib/protocolValues/runs";
import { UI_ROLE } from "@/stores/message-types";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import type { ChatGroupMark } from "@/domain/chat/chatGroups";
import { sessionById } from "@/stores/session-sets";
import { createStore } from "zustand";
import type { RunQuestion as Question } from "@arden-hq/protocol/runs";
import type { TaskProposal } from "@arden-hq/protocol/proposals";
import { useQuestionScope } from "@/stores/questions";
import { useHeldForOutage } from "@/lib/desktop/serviceScreen";
import { AskBlock } from "@/components/domain/AskBlock";
import { useTaskPage, useTaskStore } from "@/stores/tasks";
import { DestinationLink } from "@/components/domain/DestinationLink";
import type { AppDestinationRef } from "@/lib/navigation/appDestination";
import { taskTitle } from "@/domain/task/title";
import { useStore, type State } from "@/stores";
import { isSpaceConversation, isOnboardingChat } from "@/domain/chat/sessionPresentation";
import { LoadFailure } from "@/components/domain/LoadFailure";
import {
  asksAtHead,
  asksUnderTurn,
  chatBlocks,
  drawnQuestions,
  placeChatBlocks,
  usePublishChatLanding,
  type ChatTranscript,
  type DrawnQuestion
} from "@/lib/navigation/chatLanding";
import { useShallow } from "zustand/react/shallow";
import { ProposalFold, type SettledProposalState } from "./ProposalFold";
import { QuestionTimeline } from "./QuestionStack";
import { observeChatSurfaceBoundaries } from "@/features/chat/lib/chatSurfaceBoundaries";
import { AnsweredFold } from "./AnsweredFold";
import {
  useProposalRows,
  useSpaceProposals,
  type ProposalRowState,
  PROPOSAL_ROW_STATE
} from "@/stores/proposals";
import {
  placeProposals,
  type PlacedProposals,
  type ProposalPlace,
  PROPOSAL_PLACE_KIND
} from "@/domain/chat/proposalPlacement";
import { useTranscriptTurnPlacement } from "@/features/chat/hooks/useTranscriptTurnPlacement";
import { useSpaceContinuity } from "@/stores/continuity";
import {
  ChatWork,
  NO_HELD,
  useChatWork,
  useHeldApart,
  type ChatLoadFailure,
  type ChatWorkState
} from "@/features/chat/components/chatQuestionHooks";
import { useLatest } from "@/lib/react/useLatest";
import { useMirror } from "@/lib/react/useMirror";
import { LOAD_PHASE } from "@/lib/data/loadView";

const NO_DRAWN: readonly DrawnQuestion[] = [];
const NO_PROPOSALS: readonly PlacedProposals[] = [];
const NO_OFFERS: readonly TaskProposal[] = [];
const NO_FAILURES: readonly ChatLoadFailure[] = [];
const unnamed = (): undefined => undefined;

function useAnchoredQuestionIds(): ReadonlySet<string> {
  const order = useStore((state) => state.order);
  const display = useStore((state) => state.transcriptDisplay);
  return useMemo(() => {
    const ids = new Set<string>();
    for (const id of order) {
      const questionId = display.get(id)?.questionAnswerId;
      if (questionId != null) ids.add(questionId);
    }
    return ids;
  }, [order, display]);
}

export function ChatQuestions({
  sessionId,
  children
}: {
  sessionId: string;
  children: ReactNode;
}): React.JSX.Element {
  const spaceScope = useStore((state) => {
    const session = sessionById(state.sessions, sessionId);
    return session && isSpaceConversation(session) ? spaceIdOf(session.space) : null;
  });
  const quiet = useStore((state) => isOnboardingChat(sessionById(state.sessions, sessionId)));
  const {
    questions,
    phase: questionPhase,
    initialRead: questionsRead,
    retry: retryQuestions
  } = useQuestionScope(
    questionOptions(
      spaceScope
        ? { space_id: spaceScope, state: RUN_QUESTION_STATE.all }
        : { session_id: sessionId, state: RUN_QUESTION_STATE.all }
    )
  );
  const { page, phase, retry } = useTaskPage({ sessionId });
  const questionsHeld = useHeldForOutage({
    failed: questionPhase === LOAD_PHASE.error,
    retry: retryQuestions
  });
  const tasksHeld = useHeldForOutage({ failed: phase === LOAD_PHASE.error, retry });
  const { loaded, turns } = useTranscriptTurnPlacement();
  const { entry: proposalEntry, initialRead: proposalsRead } = useSpaceProposals(spaceScope);
  const proposals = useMemo(() => {
    if (!proposalEntry) return NO_PROPOSALS;
    const rows = proposalEntry.value;
    if (rows.length === 0) return NO_PROPOSALS;
    return placeProposals(rows, turns);
  }, [proposalEntry, turns]);
  const proposalsMutable = proposalEntry !== null && proposalEntry.phase !== LOAD_PHASE.error;
  const continuity = useSpaceContinuity(spaceScope);
  const [visitMark, setVisitMark] = useState<number | undefined>(undefined);
  if (visitMark === undefined && continuity?.value)
    setVisitMark(continuity.value.seen.seen_through.question_changes_through);
  const settledSeenThrough = spaceScope === null ? undefined : (visitMark ?? null);
  const [heldApart, setHeldApart] = useState<ReadonlySet<string>>(NO_HELD);
  const openNow = questions.filter(
    (question) =>
      question.status === RUN_QUESTION_STATUS.open && !heldApart.has(question.question_id)
  );
  if (openNow.length > 0)
    setHeldApart(new Set([...heldApart, ...openNow.map((question) => question.question_id)]));
  const drawn = useMemo(
    () =>
      drawnQuestions({
        sessionId,
        questions,
        loaded,
        turns,
        settledSeenThrough,
        seenOpen: heldApart
      }),
    [sessionId, questions, loaded, turns, settledSeenThrough, heldApart]
  );
  const mutable = phase === LOAD_PHASE.ready;
  const questionsReady = questionPhase !== LOAD_PHASE.error;
  const [questionsLoaded, setQuestionsLoaded] = useState(false);
  if (!questionsLoaded && questionPhase === LOAD_PHASE.ready && questionsRead && proposalsRead)
    setQuestionsLoaded(true);
  const initialTimelineRead = questionsRead && proposalsRead;
  const retries = useLatest({ questions: retryQuestions, tasks: retry });
  const retryQuestionsNow = useCallback(() => retries.current.questions(), [retries]);
  const retryTasksNow = useCallback(() => retries.current.tasks(), [retries]);
  const questionsFailed = questionPhase === LOAD_PHASE.error && !questionsHeld;
  const tasksFailed = phase === LOAD_PHASE.error && !tasksHeld;
  const loadFailures = useMemo<readonly ChatLoadFailure[]>(
    () => [
      ...(questionsFailed ? [{ kind: "questions" as const, retry: retryQuestionsNow }] : []),
      ...(tasksFailed ? [{ kind: "tasks" as const, retry: retryTasksNow }] : [])
    ],
    [questionsFailed, tasksFailed, retryQuestionsNow, retryTasksNow]
  );
  const work = useMemo<ChatWorkState>(
    () => ({
      sessionId,
      spaceId: spaceScope,
      page,
      mutable,
      questions,
      questionsReady,
      questionsLoaded,
      initialTimelineRead,
      drawn,
      settledSeenThrough,
      heldApart,
      quiet,
      proposals,
      proposalsMutable,
      loadFailures
    }),
    [
      sessionId,
      spaceScope,
      page,
      mutable,
      questions,
      questionsReady,
      questionsLoaded,
      initialTimelineRead,
      drawn,
      settledSeenThrough,
      heldApart,
      quiet,
      proposals,
      proposalsMutable,
      loadFailures
    ]
  );
  const [store] = useState(() => createStore<ChatWorkState | null>(() => work));
  useMirror(work, (next) => store.setState(next, true), { restartOn: [store], beforePaint: true });
  return <ChatWork value={store}>{children}</ChatWork>;
}

export function ChatLanding({
  segmentIndexByTurn,
  ...source
}: Omit<ChatTranscript, "targets"> & {
  segmentIndexByTurn: ReadonlyMap<string, number>;
}): null {
  const work = useChatWork((state) => state);
  const targets = useMemo(
    () =>
      placeChatBlocks(
        work === null ? [] : chatBlocks(work.quiet ? { ...work, questions: [] } : work),
        segmentIndexByTurn
      ),
    [work, segmentIndexByTurn]
  );
  usePublishChatLanding({ ...source, targets });
  return null;
}

export function TurnQuestions({
  turnId,
  userId
}: {
  turnId: string;
  userId: string | null;
}): React.JSX.Element {
  const asks = useChatWork(
    useShallow((work) => (work === null ? NO_DRAWN : asksUnderTurn(work.drawn, turnId, userId)))
  );
  const endedAt = useStore((state) =>
    userId === null ? null : (state.messages.get(userId)?.turn?.endedAt ?? null)
  );
  return (
    <>
      <AskTimeline
        asks={asks}
        after={{ runId: null, turnId, at: null, until: endedAt, continues: false }}
      />
      <ChatProposals at={{ kind: "turn", turnKey: turnId }} />
    </>
  );
}

export function ChatLoadErrors(): React.JSX.Element | null {
  const failures = useChatWork((work) => work?.loadFailures ?? NO_FAILURES);
  if (failures.length === 0) return null;
  return (
    <div className="reading-column mb-2">
      {failures.map(({ kind, retry }) => (
        <LoadFailure key={kind} kind={kind} onRetry={retry} />
      ))}
    </div>
  );
}

export function ChatHeadAsks(): React.JSX.Element | null {
  const asks = useChatWork(
    useShallow((work) => (work === null ? NO_DRAWN : asksAtHead(work.drawn)))
  );
  if (asks.length === 0) return null;
  return (
    <div className="chat-head-asks">
      <AskTimeline asks={asks} />
    </div>
  );
}

function AskTimeline({
  asks,
  after
}: {
  asks: readonly DrawnQuestion[];
  after?: ChatGroupMark | undefined;
}) {
  const answeredElsewhere = useAnchoredQuestionIds();
  const questionsReady = useChatWork((work) => work?.questionsReady ?? false);
  const continuity = useChatWork((work) => work !== null && work.spaceId !== null);
  const quiet = useChatWork((work) => work?.quiet ?? false);
  const heldApart = useHeldApart();
  const foreign = useMemo(
    () => asks.filter((item) => item.foreign).map((item) => item.question),
    [asks]
  );
  const spaceId = useChatWork((work) => work?.spaceId ?? null);
  useTaskPage({ spaceId: foreign.length === 0 ? null : spaceId });
  const taskNames = useTaskStore(
    useShallow((state) =>
      foreign.map((question) => {
        const task = question.context.task;
        return task.kind === RUN_TASK_BINDING.task
          ? taskTitle(state.tasks.get(task.item_id)?.text ?? "")
          : "";
      })
    )
  );
  const chatNames = useStore(
    useShallow((state) => foreign.map((question) => foreignSourceName(state, question)))
  );
  const nameOf = useMemo(() => {
    if (foreign.length === 0) return unnamed;
    const byId = new Map(
      foreign.map((question, index) => [
        question.question_id,
        taskNames[index] || chatNames[index] || undefined
      ])
    );
    return (question: Question) => byId.get(question.question_id);
  }, [foreign, taskNames, chatNames]);
  const questions = useMemo(() => asks.map((item) => item.question), [asks]);
  if (questions.length === 0) return null;
  const foreignIds = new Set(foreign.map((question) => question.question_id));
  return (
    <QuestionTimeline
      questions={questions}
      after={after}
      continuity={continuity}
      heldApart={heldApart}
      answeredElsewhere={answeredElsewhere}
      nameOf={nameOf}
    >
      {(question) =>
        foreignIds.has(question.question_id) ? (
          <AskBlock
            question={question}
            task={null}
            mutable={questionsReady}
            source={<ForeignSource question={question} />}
            continuity={continuity}
          />
        ) : (
          <AskBlock
            question={question}
            task={null}
            mutable={questionsReady}
            continuity={continuity}
            offer={quiet}
          />
        )
      }
    </QuestionTimeline>
  );
}

export function AnsweredAsk({ id }: { id: string }): React.JSX.Element | null {
  const questionId = useStore((state) => {
    const message = state.messages.get(id);
    return message?.role === UI_ROLE.user ? message.questionAnswerId : undefined;
  });
  const drawn = useChatWork((work) =>
    questionId === undefined
      ? undefined
      : work?.drawn.find((item) => item.question.question_id === questionId)
  );
  const boundTask = drawn?.question.context.task;
  const taskId = boundTask?.kind === RUN_TASK_BINDING.task ? boundTask.item_id : undefined;
  const task = useChatWork((work) =>
    taskId === undefined ? undefined : work?.page?.items.find((item) => item.item_id === taskId)
  );
  const continuity = useChatWork((work) => work !== null && work.spaceId !== null);
  if (drawn?.question.status !== RUN_QUESTION_STATUS.resolved) return null;
  return (
    <AnsweredFold
      questions={[drawn.question]}
      continuity={continuity}
      fresh={false}
      nameOf={() => (task === undefined ? undefined : taskTitle(task.text))}
    />
  );
}

export function ForeignSource({ question }: { question: Question }): React.JSX.Element {
  const name = useStore((state) => foreignSourceName(state, question)) || "Another chat";
  const chatRef = useStore((state) => foreignSourceRef(state, question));
  const task = question.context.task;
  let destination: AppDestinationRef | undefined;
  if (task.kind === RUN_TASK_BINDING.task) destination = { kind: "task", item_id: task.item_id };
  else if (chatRef !== undefined) destination = { kind: "session", session_ref: chatRef };
  if (destination === undefined) return <>{name}</>;
  return <DestinationLink destinationRef={destination}>{name}</DestinationLink>;
}

function foreignSourceRef(state: State, question: Question): string | undefined {
  const origin = foreignOrigin(question);
  return (
    sessionById(state.sessions, origin)?.public_ref ??
    Object.values(state.backgroundAgents.rows).find((agent) => agent.childSessionId === origin)
      ?.agentRef ??
    undefined
  );
}

function foreignOrigin(question: Question): string {
  return question.context.origin.kind === RUN_ORIGIN_KIND.chat
    ? question.context.origin.session_id
    : question.session_id;
}

const nameTextOf = (session: { readonly name: SessionName } | undefined): string | undefined =>
  session === undefined ? undefined : (nameText(session.name) ?? undefined);

function foreignSourceName(state: State, question: Question): string {
  const origin = foreignOrigin(question);
  const named = (name: string | null | undefined) => (name?.trim() ? name.trim() : undefined);
  return (
    named(nameTextOf(sessionById(state.sessions, origin))) ??
    named(
      question.source_title.kind === QUESTION_PART.present ? question.source_title.title : undefined
    ) ??
    named(
      Object.values(state.backgroundAgents.rows).find((agent) => agent.childSessionId === origin)
        ?.command
    ) ??
    ""
  );
}

export function ChatProposals({ at }: { at: ProposalPlace }): React.JSX.Element | null {
  const attach = useCallback((node: HTMLDivElement | null) => {
    if (node === null || node.closest(".chat-row") !== null) return;
    return observeChatSurfaceBoundaries(node);
  }, []);
  const key = at.kind === PROPOSAL_PLACE_KIND.head ? "head" : `turn:${at.turnKey}`;
  const group = useChatWork((work) => work?.proposals.find((entry) => entry.key === key));
  const [seen, setSeen] = useState<ReadonlySet<string>>(NO_HELD);
  const rows = useProposalRows(group?.proposals ?? NO_OFFERS);
  const waiting = rows
    .filter(
      (row) => row.state === PROPOSAL_ROW_STATE.offered || row.state === PROPOSAL_ROW_STATE.starting
    )
    .map((row) => row.proposal.proposal_id);
  if (waiting.some((id) => !seen.has(id))) setSeen(new Set([...seen, ...waiting]));
  const settled = rows.flatMap(({ proposal, state }) => {
    const handled = settledState(state);
    return handled === undefined ? [] : [{ proposal, state: handled }];
  });
  if (settled.length === 0) return null;
  return (
    <div ref={attach} className="chat-proposals">
      {settled.map(({ proposal, state }) => (
        <ProposalFold
          key={proposal.proposal_id}
          proposal={proposal}
          state={state}
          fresh={seen.has(proposal.proposal_id)}
        />
      ))}
    </div>
  );
}

function settledState(state: ProposalRowState): SettledProposalState | undefined {
  switch (state) {
    case PROPOSAL_ROW_STATE.offered:
    case PROPOSAL_ROW_STATE.starting:
      return undefined;
    case PROPOSAL_ROW_STATE.started:
    case PROPOSAL_ROW_STATE.later:
    case PROPOSAL_ROW_STATE.skipping:
    case PROPOSAL_ROW_STATE.skipped:
    case PROPOSAL_ROW_STATE.expired:
    case PROPOSAL_ROW_STATE.retired:
      return state;
  }
}
