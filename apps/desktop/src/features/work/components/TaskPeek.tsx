import { Button } from "@/components/ui/Button";
import { RUN_QUESTION_STATUS } from "@/lib/protocolValues/runs";
import { useId, useMemo, useRef, useState } from "react";
import { AnimatePresence } from "motion/react";
import type {
  SpaceTask,
  SpaceWorkPage,
  UpdateSpaceTaskPatch
} from "@arden-hq/protocol/spaces/work";
import { iconKeyForText } from "@arden-hq/protocol/views";
import { Card, SurfaceBody } from "@/components/layout/Layout";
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
import { TAB_PANEL_KIND } from "@/components/ui/TabPanelsValues";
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
import {
  changeTask,
  closeTaskPeek,
  stopFailure,
  stopTask,
  useTaskStore,
  TASK_STOP_STATE_PHASE
} from "@/stores/tasks";
import {
  navigateToRun,
  navigateToSession,
  navigateToTaskAnswer,
  navigateToTaskSource
} from "@/actions/navigation";
import { taskMeaning, TASK_MEANING_KIND } from "@/domain/task/taskTruth";
import { WORK_STATE } from "@/domain/work/workState";
import "@/features/work/task-chat.css";
import { parseTaskNote, unrepeatedRunWords } from "@/features/work/lib/taskNote";
import { type TaskHistoryRow, taskHistoryRows } from "./taskPeekText";
import type { TaskEvidenceHandle } from "./TaskEvidence";
import { TaskPeekRule } from "./TaskPeekParts";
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
  SPACE_TASK_OWNER,
  SPACE_TASK_SOURCE_KIND,
  SPACE_TASK_STATUS
} from "@/lib/protocolValues/spaces";
import {
  TASK_PEEK_TAB,
  type TaskPeekTab,
  TASK_PEEK_CONTENT_TO,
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
  } = useQuestionScope({ item_id: item.item_id, state: "all" });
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
  const origin = item.sources.find((source) => source.kind === SPACE_TASK_SOURCE_KIND.chat);
  const run = page.runs.find((attempt) => attempt.item_id === item.item_id);
  const meaning = recordNextMeaning(
    item,
    taskMeaning({
      item,
      openQuestions: pendingQuestions.length,
      pendingApprovals: taskApprovals.length,
      attempts: run?.attempt_count ?? 0,
      activeRun: run?.running ?? false
    })
  );
  const state = meaning.state;
  const asking = meaning.kind === TASK_MEANING_KIND.actionable;
  const pending = asking ? pendingQuestions : [];
  const approvals = asking ? taskApprovals : [];
  const result = page.results.find((entry) => entry.item_id === item.item_id);
  const events = page.events.filter((event) => event.item_id === item.item_id);
  const attachments = page.attachments.filter((attachment) => attachment.item_id === item.item_id);
  const note = useMemo(() => parseTaskNote(item.body), [item.body]);
  const progress = useSessionLiveStatus({
    sessionId: run?.session_id ?? null,
    runId: state === WORK_STATE.working ? (run?.chat_run_id ?? null) : null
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
  const stoppedRunWords = unrepeatedRunWords(run?.result, item.stop_reason, result?.text);
  const saidSomething =
    history.length > 0 ||
    state === WORK_STATE.onHold ||
    (state === WORK_STATE.stopped && (Boolean(item.stop_reason) || stoppedRunWords !== null));
  const record = taskRecord(item);
  const latest = record ?? (result ? { text: result.text, at: result.created_at } : null);
  const runs = run?.attempt_count ?? 0;
  const next =
    item.owner === SPACE_TASK_OWNER.worker &&
    item.status === SPACE_TASK_STATUS.open &&
    !item.blocked
      ? item.next_attempt_at
      : null;
  const stepsDone = note.steps.filter((step) => step.done).length;
  const stopState = useTaskStore((state) => state.stops.get(item.item_id));
  const stopInFlight = stopState?.phase === TASK_STOP_STATE_PHASE.requested;
  const stopLocked = stopInFlight || stopState?.phase === TASK_STOP_STATE_PHASE.acknowledged;
  useAfterLayout(() => bodyRef.current?.scrollTo({ top: 0 }), [item.item_id]);
  useAfterLayout(() => {
    if (jump.n > 0)
      (jump.to === TASK_PEEK_CONTENT_TO.steps ? stepsRef : criteriaRef).current?.scrollIntoView({
        block: "start"
      });
  }, [jump]);
  const update = async (patch: UpdateSpaceTaskPatch) => {
    if (!mutable || busy) return;
    setError(null);
    try {
      await changeTask(item, patch);
    } catch (error) {
      fail("Couldn’t save this change.", "change Task", error, "Review the Task and try again.");
    }
  };
  const stop = async () => {
    if (!run?.running || stopLocked) return;
    setError(null);
    await stopTask(item);
    const failure = stopFailure(useTaskStore.getState().stops.get(item.item_id));
    if (failure !== null) setError(failure);
  };
  const openRun = () => {
    if (!run) return;
    const navigation =
      run.chat_run_id === null ? navigateToSession(run.session_id) : navigateToRun(run.chat_run_id);
    const failed = (error: unknown) => fail("Couldn’t open the run.", "open Task run", error);
    void navigation.then(closeTaskPeek).catch(failed);
  };
  const locked = !mutable || busy;
  const chrome = pending.length > 0 || questionPhase === LOAD_PHASE.error;
  return (
    <>
      <div className={`task-peek__meaning-region ${CONTENT_LINE}`}>
        <Card label="Task meaning">
          <div className="task-peek__meaning">
            {meaningContext && (
              <div className="task-peek__meaning-context">
                <span className="task-peek__meaning-label">Context</span>
                <WikiLinks>
                  <Markdown content={meaningContext} className="typeset-compact" />
                </WikiLinks>
              </div>
            )}
            <p className="task-peek__meaning-next">
              <span className="task-peek__meaning-label">Next</span>
              <span>
                {meaning.actor && <strong className="mr-1.5">{meaning.actor}</strong>}
                {meaning.action}
              </span>
            </p>
          </div>
        </Card>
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
      </div>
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
      />
      {state === WORK_STATE.working &&
        !progress.terminal &&
        run &&
        !asking &&
        (progress.line !== null || progressIcon) &&
        taskLiveLine({ progress, progressIcon, openRun })}
      <AnimatePresence initial={false}>
        {chrome && <TaskPeekRule key="rule" />}
        {chrome && (
          <PresenceRise
            key="asks"
            className={`task-peek__asks ${CONTENT_LINE}`}
            enter={ROUTE_FADE_TRANSITION}
          >
            {pending.length > 0 && (
              <section className="task-peek__ask">
                {pending.map((question) => (
                  <p
                    key={question.question_id}
                    className="task-peek__ask-line"
                    data-question-id={question.question_id}
                  >
                    <span className="task-peek__ask-prompt">{question.content.prompt}</span>
                    <Button
                      variant="bare"
                      className="task-peek__ask-door"
                      onClick={() => {
                        void navigateToTaskAnswer(question).then((opened) => {
                          if (opened) closeTaskPeek();
                        });
                      }}
                    >
                      {isSpaceChat(sessions, question.destination_session_id)
                        ? "Answer in the Space chat ›"
                        : "Answer in the chat ›"}
                    </Button>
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
      <div className={`task-peek__tabrow ${CONTENT_LINE}`} data-line="">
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
        <TabPanel
          id={`${panelId}-updates`}
          label="Updates"
          kind={TAB_PANEL_KIND.task}
          active={tab === TASK_PEEK_TAB.updates}
        >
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
        <TabPanel
          id={`${panelId}-note`}
          label="Description"
          kind={TAB_PANEL_KIND.task}
          active={tab === TASK_PEEK_TAB.note}
        >
          {taskNoteSection({
            item,
            note,
            stepsDone,
            stepsRef,
            criteriaRef,
            locked,
            onToggleStep: (index, checked) =>
              void update({ body: toggleTaskItem(item.body ?? "", index, checked) })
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
