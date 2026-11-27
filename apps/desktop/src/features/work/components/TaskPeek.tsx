import { BareButton } from "@/components/ui/Button";
import { RUN_QUESTION_STATUS } from "@arden-hq/protocol/runs";
import { useId, useMemo, useRef, useState } from "react";
import { AnimatePresence } from "motion/react";
import {
  EVENT_ITEM,
  TASK_BLOCK,
  TASK_BODY,
  TASK_CHANGE,
  TASK_NEXT_ATTEMPT,
  type SpaceTask,
  type SpaceWorkPage,
  type TaskChange
} from "@arden-hq/protocol/spaces/work";
import { RUN_PAGE, RUN_QUESTION_FILTER, RUN_QUESTION_STATE } from "@arden-hq/protocol/runs";
import { iconKeyForText } from "@arden-hq/protocol/views";
import { SurfaceBody } from "@/components/layout/Layout";
import { TaskMeaning } from "@/components/layout/TaskMeaning";
import { Links } from "@/components/layout/Links";
import { History, MessageSquare } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { TaskState } from "@/components/layout/TaskState";
import { LoadFailure } from "@/components/domain/LoadFailure";
import { WikiLinks } from "@/components/domain/WikiLinks";
import { InlineError } from "@/components/ui/InlineError";
import { CONTENT_LINE } from "@/components/ui/ListRow";
import { Markdown } from "@/components/ui/Markdown";
import { PresenceRise } from "@/components/ui/PresenceRise";
import { createTabs } from "@/components/ui/Tabs";
import { TabPanel } from "@/components/ui/TabPanels";
import { useFold } from "@/components/ui/useFold";
import { useCopy } from "@/hooks/useCopy";
import { useMutationState } from "@/hooks/useMutationState";
import { useRefReader } from "@/hooks/useRefReader";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useHeldForOutage } from "@/lib/desktop/serviceScreen";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { ROUTE_FADE_TRANSITION } from "@/lib/motion/tokens";
import { toggleTaskItem } from "@/lib/markdown/markdownTasks";
import { useStore } from "@/stores";
import { useQuestionScope } from "@/stores/questions";
import { changeTask, closeTaskPeek, stopFailure, stopTask, useTaskStore } from "@/stores/tasks";
import {
  navigateToRun,
  navigateToSession,
  navigateToTaskAnswer,
  navigateToTaskSource
} from "@/actions/navigation";
import { taskMeaning } from "@/domain/task/taskTruth";
import { parseTaskNote, taskBodyText, unrepeatedRunWords } from "@/features/work/lib/taskNote";
import {
  type TaskHistoryRow,
  stopReasonOf,
  taskHistoryRows,
  taskRunChatId,
  taskRunResultText,
  taskRunning
} from "./taskPeekText";
import type { TaskEvidenceHandle } from "./TaskEvidence";
import {
  recordNextMeaning,
  taskFacts,
  taskLiveLine,
  taskNoteSection,
  taskRecord
} from "./TaskPeekSections";
import { TaskPeekStateRow } from "./TaskPeekStateRow";
import { TaskPeekUpdates } from "./TaskPeekUpdates";
import {
  type TaskPeekTab,
  type TaskPeekContentTo,
  isSpaceChat
} from "@/features/work/components/taskPeekValues";
import { LOAD_PHASE } from "@/lib/data/loadView";
const { Tabs, Tab } = createTabs<TaskPeekTab>();

export function TaskPeekContent({
  item,
  page,
  home,
  mutable
}: {
  item: SpaceTask;
  page: SpaceWorkPage;
  home: string | null;
  mutable: boolean;
}): React.JSX.Element {
  const sessions = useStore((state) => state.sessions);
  const {
    questions,
    phase: questionPhase,
    retry: retryQuestions
  } = useQuestionScope({
    filter: { kind: RUN_QUESTION_FILTER.task, item_id: item.item_id },
    state: RUN_QUESTION_STATE.all,
    page: { kind: RUN_PAGE.first }
  });
  const questionsHeld = useHeldForOutage({
    failed: questionPhase === LOAD_PHASE.error,
    retry: retryQuestions
  });
  const pendingQuestions = questions.filter(
    (question) => question.status === RUN_QUESTION_STATUS.open
  );
  const taskApprovals = page.approvals.filter((approval) => approval.item_id === item.item_id);
  const busy = useTaskStore((state) => state.busy.has(item.item_id));
  const { error, fail: setError } = useMutationState();
  const [copied, copy] = useCopy();
  const [choosingChat, setChoosingChat] = useState(false);
  const [tab, setTab] = useState<TaskPeekTab>("updates");
  const [jump, setJump] = useState<{ readonly to: TaskPeekContentTo; readonly n: number }>({
    to: "steps",
    n: 0
  });
  const panelId = useId();
  const evidence = useRef<TaskEvidenceHandle>(null);
  const evidenceHandle = useRefReader(evidence);
  const bodyRef = useRef<HTMLDivElement>(null);
  const stepsRef = useRef<HTMLDivElement>(null);
  const criteriaRef = useRef<HTMLDivElement>(null);
  const origin = item.sources.find((source) => source.kind === "chat");
  const run = page.runs.find((attempt) => attempt.item_id === item.item_id);
  const meaning = recordNextMeaning(
    item,
    taskMeaning({
      item,
      openQuestions: pendingQuestions.length,
      pendingApprovals: taskApprovals.length,
      attempts: run?.attempt_count ?? 0,
      activeRun: taskRunning(run)
    })
  );
  const state = meaning.state;
  const asking = meaning.kind === "actionable";
  const pending = asking ? pendingQuestions : [];
  const approvals = asking ? taskApprovals : [];
  const result = page.results.find((entry) => entry.item_id === item.item_id);
  const events = page.events.filter(
    (event) => event.item.kind === EVENT_ITEM.item && event.item.item_id === item.item_id
  );
  const attachments = page.attachments.filter((attachment) => attachment.item_id === item.item_id);
  const note = useMemo(() => parseTaskNote(item.body), [item.body]);
  const progress = useSessionLiveStatus({
    sessionId: run?.session_id ?? null,
    runId: state === "working" && run ? taskRunChatId(run) : null
  });
  const progressIcon = progress.line ? iconKeyForText(progress.line) : null;
  const context = note.description?.split(/\n\s*\n/)[0]?.trim() || null;
  const meaningContext = context && context !== item.text.trim() ? context : null;
  const fail = (title: string, action: string, error: unknown, refused = "Try again.") =>
    setError(`${title} ${reportActionFailure(`${action} ${item.item_id}`, error, { refused })}`);
  const openSource = () => {
    if (!origin) return;
    void navigateToTaskSource(origin)
      .then((navigation) => {
        if (navigation.ok) closeTaskPeek();
        else setError(navigation.error);
      })
      .catch((error: unknown) => fail("Couldn’t open the source Chat.", "open Task source", error));
  };
  const history = taskHistoryRows(item, events, page.comments, questions);
  const entry = (row: TaskHistoryRow) => ({
    id: row.id,
    at: row.at,
    verb: row.verb,
    content: (
      <WikiLinks>
        <Markdown content={row.text} className="typeset-compact" />
      </WikiLinks>
    )
  });
  const earlier = useFold(history);
  const recent = earlier.shown.map(entry);
  const stopReason = stopReasonOf(item);
  const stoppedRunWords = unrepeatedRunWords(taskRunResultText(run), stopReason, result?.text);
  const saidSomething =
    history.length > 0 ||
    state === "on_hold" ||
    (state === "stopped" && (Boolean(stopReason) || stoppedRunWords !== null));
  const record = taskRecord(item);
  const latest = record ?? (result ? { text: result.text, at: result.created_at } : null);
  const runs = run?.attempt_count ?? 0;
  const next =
    item.owner === "worker" &&
    item.status === "open" &&
    item.block.kind === TASK_BLOCK.unblocked &&
    item.next_attempt.kind === TASK_NEXT_ATTEMPT.at
      ? item.next_attempt.at
      : null;
  const stepsDone = note.steps.filter((step) => step.done).length;
  const stopState = useTaskStore((state) => state.stops.get(item.item_id));
  const stopInFlight = stopState?.phase === "requested";
  const stopLocked = stopInFlight || stopState?.phase === "acknowledged";
  useAfterLayout(() => bodyRef.current?.scrollTo({ top: 0 }), [item.item_id]);
  useAfterLayout(() => {
    if (jump.n > 0)
      (jump.to === "steps" ? stepsRef : criteriaRef).current?.scrollIntoView({
        block: "start"
      });
  }, [jump]);
  const update = async (changes: ReadonlyArray<TaskChange>) => {
    if (!mutable || busy) return;
    setError(null);
    try {
      await changeTask(item, changes);
    } catch (error) {
      fail("Couldn’t save this change.", "change Task", error, "Review the Task and try again.");
    }
  };
  const stop = async () => {
    if (!taskRunning(run) || stopLocked) return;
    setError(null);
    await stopTask(item);
    const failure = stopFailure(useTaskStore.getState().stops.get(item.item_id));
    if (failure !== null) setError(failure);
  };
  const openRun = () => {
    if (!run) return;
    const chatRunId = taskRunChatId(run);
    const navigation =
      chatRunId === null ? navigateToSession(run.session_id) : navigateToRun(chatRunId);
    const failed = (error: unknown) => fail("Couldn’t open the run.", "open Task run", error);
    void navigation.then(closeTaskPeek).catch(failed);
  };
  const locked = !mutable || busy;
  const chrome = pending.length > 0 || questionPhase === LOAD_PHASE.error;
  return (
    <>
      <TaskMeaning
        context={
          meaningContext && (
            <WikiLinks>
              <Markdown content={meaningContext} className="typeset-compact" />
            </WikiLinks>
          )
        }
        actor={meaning.actor}
        action={meaning.action}
      >
        <Links
          links={[
            ...(origin
              ? [
                  {
                    key: "source",
                    icon: <MessageSquare size={ICON.SM} aria-hidden />,
                    label: "Source chat",
                    onOpen: openSource
                  }
                ]
              : []),
            ...(run
              ? [
                  {
                    key: "worker",
                    icon: <History size={ICON.SM} aria-hidden />,
                    label: "Worker chat",
                    onOpen: openRun
                  }
                ]
              : [])
          ]}
        />
      </TaskMeaning>
      {taskFacts({
        item,
        home,
        run,
        runs,
        next,
        note,
        stepsDone,
        openRun,
        openSteps: () => {
          setTab("note");
          setJump((current) => ({ to: "steps", n: current.n + 1 }));
        },
        openCriteria: () => {
          setTab("note");
          setJump((current) => ({ to: "criteria", n: current.n + 1 }));
        }
      })}
      <TaskPeekStateRow
        item={item}
        state={state}
        asking={asking}
        run={run}
        locked={locked}
        questionsReady={questionPhase === LOAD_PHASE.ready}
        stopState={stopState}
        stopInFlight={stopInFlight}
        stopLocked={stopLocked}
        update={update}
        stop={stop}
        openSource={openSource}
        moveToChat={() => {
          setTab("updates");
          setChoosingChat(true);
        }}
        addFile={() => {
          setTab("note");
          evidenceHandle()?.pick();
        }}
        invalidWake={() => setError("Choose a future wake date.")}
        live={
          state === "working" &&
          !progress.terminal &&
          run &&
          !asking &&
          (progress.line !== null || progressIcon) &&
          taskLiveLine({ progress, progressIcon, openRun })
        }
        rule={chrome}
      />
      <AnimatePresence initial={false}>
        {chrome && (
          <PresenceRise
            key="asks"
            className={`flex-none pt-3.5 pb-4 [&>*+*]:mt-3 ${CONTENT_LINE}`}
            enter={ROUTE_FADE_TRANSITION}
          >
            {pending.length > 0 && (
              <section className="[&>*+*]:mt-3">
                {pending.map((question) => (
                  <p
                    key={question.question_id}
                    className="flex flex-wrap items-baseline gap-y-1 gap-x-2.5 my-0 text-[length:var(--text-label)] leading-[var(--leading-reading)] text-ink"
                    data-question-id={question.question_id}
                  >
                    <span className="min-w-0 [text-wrap:pretty]">{question.content.prompt}</span>
                    <BareButton
                      className="text-ink [font:inherit] font-medium underline decoration-line-strong underline-offset-[3px] cursor-default whitespace-nowrap hover:decoration-ink"
                      onClick={() => {
                        void navigateToTaskAnswer(question).then((opened) => {
                          if (opened) closeTaskPeek();
                        });
                      }}
                    >
                      {isSpaceChat(sessions, question.destination_session_id)
                        ? "Answer in the Space chat ›"
                        : "Answer in the chat ›"}
                    </BareButton>
                  </p>
                ))}
              </section>
            )}
            {questionPhase === LOAD_PHASE.error && !questionsHeld && (
              <LoadFailure kind="questions" onRetry={retryQuestions} />
            )}
          </PresenceRise>
        )}
      </AnimatePresence>
      <div
        className={`flex items-center flex-none ${chrome ? "mt-0.5" : ""} ${CONTENT_LINE}`}
        data-line=""
      >
        <Tabs value={tab} onChange={setTab} variant="pill" label="Show">
          <Tab value="updates" controls={`${panelId}-updates`}>
            Updates
          </Tab>
          <Tab value="note" controls={`${panelId}-note`}>
            Description
          </Tab>
        </Tabs>
      </div>
      <SurfaceBody kind="peek" ref={bodyRef}>
        <TabPanel id={`${panelId}-updates`} label="Updates" kind="task" active={tab === "updates"}>
          <TaskPeekUpdates
            item={item}
            state={state}
            stoppedRunWords={stoppedRunWords}
            latest={latest}
            record={record}
            result={result}
            approvals={approvals}
            attachments={attachments}
            mutable={!locked}
            saidSomething={saidSomething}
            copied={copied}
            onCopy={(text) => void copy(text)}
            evidence={evidence}
            recent={recent}
            earlier={earlier}
            choosingChat={choosingChat}
            closeMove={() => setChoosingChat(false)}
          />
        </TabPanel>
        <TabPanel id={`${panelId}-note`} label="Description" kind="task" active={tab === "note"}>
          {taskNoteSection({
            item,
            note,
            stepsDone,
            stepsRef,
            criteriaRef,
            locked,
            onToggleStep: (index, checked) =>
              void update([
                {
                  kind: TASK_CHANGE.body,
                  body: {
                    kind: TASK_BODY.detailed,
                    text: toggleTaskItem(taskBodyText(item.body) ?? "", index, checked)
                  }
                }
              ])
          })}
        </TabPanel>
      </SurfaceBody>
      {error && (
        <TaskState>
          <InlineError>{error}</InlineError>
        </TaskState>
      )}
    </>
  );
}
