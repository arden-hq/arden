import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ChatGroupMark } from "@/domain/chat/chatGroups";
import { sessionById } from "@/stores/session-sets";
import { createStore } from "zustand";
import type { RunQuestion as Question } from "@arden-hq/protocol/runs";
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
  loadedTurns,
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
  proposalDecisions,
  proposalRowState,
  useSpaceProposals,
  useProposalStore,
  type ProposalRowState
} from "@/stores/proposals";
import {
  placeProposals,
  turnStarts,
  type PlacedProposals,
  type ProposalPlace
} from "@/domain/chat/proposalPlacement";
import { useSpaceContinuity } from "@/stores/continuity";
import {
  ChatWork,
  NO_HELD,
  NO_IDS,
  useChatWork,
  useHeldApart,
  type ChatLoadFailure,
  type ChatWorkState
} from "@/features/chat/components/chatQuestionHooks";

const NO_DRAWN: readonly DrawnQuestion[] = [];
const NO_PROPOSALS: readonly PlacedProposals[] = [];
const NO_FAILURES: readonly ChatLoadFailure[] = [];
const unnamed = (): undefined => undefined;

function useAnchoredQuestionIds(): ReadonlySet<string> {
  const ids = useStore(
    useShallow((state) => {
      const found: string[] = [];
      for (const id of state.order) {
        const message = state.messages.get(id);
        if (message?.role === "user" && message.questionAnswerId !== undefined)
          found.push(message.questionAnswerId);
      }
      return found.length === 0 ? NO_IDS : found;
    })
  );
  return useMemo(() => new Set(ids), [ids]);
}

export function ChatQuestions({ sessionId, children }: { sessionId: string; children: ReactNode }) {
  const spaceScope = useStore((state) => {
    const session = sessionById(state.sessions, sessionId);
    return session && isSpaceConversation(session) ? (session.space_id ?? null) : null;
  });
  const quiet = useStore((state) => isOnboardingChat(sessionById(state.sessions, sessionId)));
  const {
    questions,
    phase: questionPhase,
    initialRead: questionsRead,
    retry: retryQuestions
  } = useQuestionScope(
    spaceScope ? { space_id: spaceScope, state: "all" } : { session_id: sessionId, state: "all" }
  );
  const { page, phase, retry } = useTaskPage({ sessionId });
  const questionsHeld = useHeldForOutage({
    failed: questionPhase === "error",
    retry: retryQuestions
  });
  const tasksHeld = useHeldForOutage({ failed: phase === "error", retry });
  const rows = useStore(
    useShallow((state) => state.order.map((id) => `${id}\n${state.messages.get(id)?.turnId ?? ""}`))
  );
  const loaded = useMemo(() => {
    const entries = rows.map((row) => {
      const cut = row.indexOf("\n");
      return [row.slice(0, cut), { turnId: row.slice(cut + 1) || undefined }] as const;
    });
    return loadedTurns(
      entries.map(([id]) => id),
      new Map(entries)
    );
  }, [rows]);
  const starts = useStore(
    useShallow((state) =>
      state.order.map((id) => {
        const message = state.messages.get(id);
        return `${message?.turnId ?? ""}\n${message?.turn?.startedAt ?? ""}`;
      })
    )
  );
  const turns = useMemo(
    () =>
      turnStarts(
        starts.map((row) => {
          const cut = row.indexOf("\n");
          const at = row.slice(cut + 1);
          return { turnId: row.slice(0, cut) || undefined, at: at === "" ? undefined : Number(at) };
        })
      ),
    [starts]
  );
  const { entry: proposalEntry, initialRead: proposalsRead } = useSpaceProposals(spaceScope);
  const proposals = useMemo(() => {
    if (!proposalEntry) return NO_PROPOSALS;
    const rows = proposalEntry.value;
    if (rows.length === 0) return NO_PROPOSALS;
    return placeProposals(rows, turns);
  }, [proposalEntry, turns]);
  const proposalsMutable = proposalEntry !== null && proposalEntry.phase !== "error";
  const continuity = useSpaceContinuity(spaceScope);
  const [visitMark, setVisitMark] = useState<number | undefined>(undefined);
  if (visitMark === undefined && continuity?.value)
    setVisitMark(continuity.value.seen.seen_through.question_changes_through);
  const settledSeenThrough = spaceScope === null ? undefined : (visitMark ?? null);
  const [heldApart, setHeldApart] = useState<ReadonlySet<string>>(NO_HELD);
  const openNow = questions.filter(
    (question) => question.status === "open" && !heldApart.has(question.question_id)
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
  const mutable = phase === "ready";
  const questionsReady = questionPhase !== "error";
  const [questionsLoaded, setQuestionsLoaded] = useState(false);
  if (!questionsLoaded && questionPhase === "ready" && questionsRead && proposalsRead)
    setQuestionsLoaded(true);
  const initialTimelineRead = questionsRead && proposalsRead;
  const retries = useRef({ questions: retryQuestions, tasks: retry });
  useLayoutEffect(() => {
    retries.current = { questions: retryQuestions, tasks: retry };
  });
  const retryQuestionsNow = useCallback(() => retries.current.questions(), []);
  const retryTasksNow = useCallback(() => retries.current.tasks(), []);
  const questionsFailed = questionPhase === "error" && !questionsHeld;
  const tasksFailed = phase === "error" && !tasksHeld;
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
  useLayoutEffect(() => store.setState(work, true), [store, work]);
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

export function TurnQuestions({ turnId, userId }: { turnId: string; userId: string | null }) {
  const asks = useChatWork(
    useShallow((work) => (work === null ? NO_DRAWN : asksUnderTurn(work.drawn, turnId, userId)))
  );
  const endedAt = useStore((state) =>
    userId === null ? null : (state.messages.get(userId)?.turn?.endedAt ?? null)
  );
  return (
    <>
      <AskTimeline asks={asks} after={{ turnId, at: null, until: endedAt }} />
      <ChatProposals at={{ kind: "turn", turnKey: turnId }} />
    </>
  );
}

export function ChatLoadErrors() {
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

export function ChatHeadAsks() {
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
        return task === null ? "" : taskTitle(state.tasks.get(task.item_id)?.text ?? "");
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

export function AnsweredAsk({ id }: { id: string }) {
  const questionId = useStore((state) => {
    const message = state.messages.get(id);
    return message?.role === "user" ? message.questionAnswerId : undefined;
  });
  const drawn = useChatWork((work) =>
    questionId === undefined
      ? undefined
      : work?.drawn.find((item) => item.question.question_id === questionId)
  );
  const taskId = drawn?.question.context.task?.item_id;
  const task = useChatWork((work) =>
    taskId === undefined ? undefined : work?.page?.items.find((item) => item.item_id === taskId)
  );
  const continuity = useChatWork((work) => work !== null && work.spaceId !== null);
  if (drawn?.question.status !== "resolved") return null;
  return (
    <AnsweredFold
      questions={[drawn.question]}
      continuity={continuity}
      fresh={false}
      nameOf={() => (task === undefined ? undefined : taskTitle(task.text))}
    />
  );
}

export function ForeignSource({ question }: { question: Question }) {
  const name = useStore((state) => foreignSourceName(state, question)) || "Another chat";
  const chatRef = useStore((state) => foreignSourceRef(state, question));
  const task = question.context.task;
  let destination: AppDestinationRef | undefined;
  if (task !== null) destination = { kind: "task", item_id: task.item_id };
  else if (chatRef !== undefined) destination = { kind: "session", session_ref: chatRef };
  if (destination === undefined) return <>{name}</>;
  return <DestinationLink destinationRef={destination}>{name}</DestinationLink>;
}

function foreignSourceRef(state: State, question: Question): string | undefined {
  const origin = foreignOrigin(question);
  return (
    sessionById(state.sessions, origin)?.public_ref ??
    Object.values(state.backgroundAgents.rows).find((agent) => agent.childSessionId === origin)
      ?.agentRef
  );
}

function foreignOrigin(question: Question): string {
  return question.context.origin.kind === "chat"
    ? question.context.origin.session_id
    : question.session_id;
}

function foreignSourceName(state: State, question: Question): string {
  const origin = foreignOrigin(question);
  const named = (name: string | null | undefined) => (name?.trim() ? name.trim() : undefined);
  return (
    named(sessionById(state.sessions, origin)?.name) ??
    named(question.source_title) ??
    named(
      Object.values(state.backgroundAgents.rows).find((agent) => agent.childSessionId === origin)
        ?.command
    ) ??
    ""
  );
}

export function ChatProposals({ at }: { at: ProposalPlace }) {
  const attach = useCallback((node: HTMLDivElement | null) => {
    if (node === null || node.closest(".chat-row") !== null) return;
    return observeChatSurfaceBoundaries(node);
  }, []);
  const key = at.kind === "head" ? "head" : `turn:${at.turnKey}`;
  const group = useChatWork((work) => work?.proposals.find((entry) => entry.key === key));
  const deferred = useProposalStore((state) => state.deferred);
  const skipping = useProposalStore((state) => state.skipping);
  const settling = proposalDecisions.useStore((state) => state.settling);
  const [seen, setSeen] = useState<ReadonlySet<string>>(NO_HELD);
  const rows = (group?.proposals ?? []).map((proposal) => ({
    proposal,
    state: proposalRowState(proposal, {
      deferred,
      skipping,
      settling: settling.get(proposal.proposal_id)
    })
  }));
  const waiting = rows
    .filter((row) => row.state === "offered" || row.state === "starting")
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
    case "held":
    case "offered":
    case "starting":
      return undefined;
    case "started":
    case "later":
    case "skipping":
    case "skipped":
    case "retired":
      return state;
  }
}
