import { useId, useMemo, useRef, useState } from "react";
import { AnimatePresence } from "motion/react";
import type {
  SpaceTask,
  SpaceWorkPage,
  UpdateSpaceTaskPatch
} from "@arden-hq/protocol/spaces/work";
import { iconKeyForText } from "@arden-hq/protocol/views";
import { Card, Links, SurfaceBody, SurfaceHead } from "@/components/layout/Layout";
import { History, MessageSquare } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { TaskState } from "@/components/layout/TaskState";
import { LoadFailure } from "@/components/domain/LoadFailure";
import { WikiLinks } from "@/components/domain/WikiLinks";
import { InlineError } from "@/components/ui/InlineError";
import { CONTENT_LINE } from "@/components/ui/ListRow";
import { Markdown } from "@/components/ui/Markdown";
import { PresenceRise } from "@/components/ui/PresenceRise";
import { Skeleton } from "@/components/ui/Skeleton";
import { Spinner } from "@/components/ui/Spinner";
import { createTabs } from "@/components/ui/Tabs";
import { useFold } from "@/components/ui/useFold";
import { PeekSurface } from "@/components/workspace/PeekSurface";
import { WorkspaceResizeHandle } from "@/components/workspace/WorkspaceResizeHandle";
import { useRetainedPeek } from "@/components/workspace/useRetainedPeek";
import { useCopy } from "@/hooks/useCopy";
import { localWidth } from "@/hooks/useDragWidth";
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
import { sessionById } from "@/stores/session-sets";
import {
  changeTask,
  closeTaskPeek,
  stopFailure,
  stopTask,
  useTaskPage,
  useTaskStore
} from "@/stores/tasks";
import {
  navigateToRun,
  navigateToSession,
  navigateToTaskAnswer,
  navigateToTaskSource
} from "@/actions/navigation";
import type { SessionListItem } from "@/api/types";
import { isSpaceConversation } from "@/domain/chat/sessionPresentation";
import { taskMeaning, taskViewTruth } from "@/domain/task/taskTruth";
import { WORK_STATE } from "@/domain/work/workState";
import "@/features/work/task-chat.css";
import { parseTaskNote, unrepeatedRunWords } from "@/features/work/lib/taskNote";
import { type TaskHistoryRow, taskHistoryRows, taskHomeName } from "./taskPeekText";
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

export function TaskPeek(): React.JSX.Element | null {
  const itemId = useTaskStore((state) => state.peekId);
  const { shown, onExited } = useRetainedPeek(itemId);
  return shown ? (
    <TaskPeekQuery key={shown} itemId={shown} open={itemId !== null} onExited={onExited} />
  ) : null;
}

const TICKET_REST = 416;
const TICKET_MIN = TICKET_REST;
const TICKET_MAX = 640;
const TICKET_WIDTH = localWidth("arden.desktop.work.ticketWidth", TICKET_REST);
const documentRoot = () => document.documentElement;

function TaskPeekQuery({
  itemId,
  open,
  onExited
}: {
  itemId: string;
  open: boolean;
  onExited: () => void;
}) {
  const { page, phase, retry } = useTaskPage({ itemId });
  const item = page?.items.find((task) => task.item_id === itemId);
  const home = useStore((state) =>
    item ? taskHomeName(item, state.spaces.overview?.spaces, state.sessions) : null
  );
  const seed = useTaskStore((state) =>
    state.peekSeed?.item_id === itemId ? state.peekSeed : state.tasks.get(itemId)
  );
  const known = item ?? seed;
  const truth = taskViewTruth({ phase, hasItem: Boolean(item && page) });
  const [titleOpen, setTitleOpen] = useState(false);
  return (
    <div className="task-peek-host">
      <PeekSurface
        open={open}
        onClose={closeTaskPeek}
        onExited={onExited}
        layer="task-peek"
        ariaLabel={known ? `Task: ${known.text}` : "Task"}
        className="peek-ticket work-ticket absolute"
      >
        <WorkspaceResizeHandle
          target={documentRoot}
          cssVar="--work-ticket-w"
          store={TICKET_WIDTH}
          min={TICKET_MIN}
          max={TICKET_MAX}
          edge="start"
          label="Resize task panel"
          className="max-[900px]:hidden"
        />
        <SurfaceHead
          title={known?.text ?? "Task"}
          wrap={titleOpen ? "open" : "clamped"}
          onTitleClick={() => setTitleOpen((current) => !current)}
          onClose={closeTaskPeek}
          closeLabel="Close task panel"
        />
        {truth.kind === "refreshing" && <Spinner label="Refreshing Task" />}
        {(truth.kind === "failed" || truth.kind === "stale") && (
          <TaskState>
            <InlineError onRetry={retry}>{truth.message}</InlineError>
          </TaskState>
        )}
        {item && page && (
          <TaskPeekContent
            key={itemId}
            item={item}
            page={page}
            home={home}
            mutable={truth.mutable}
          />
        )}
        {!(item && page) && truth.kind === "loading" && <Skeleton height="6rem" />}
        {!(item && page) && truth.kind === "unavailable" && (
          <TaskState>
            <InlineError tone="muted">{truth.message}</InlineError>
          </TaskState>
        )}
      </PeekSurface>
    </div>
  );
}

type TaskPeekTab = "updates" | "note";
const { Tabs, Tab } = createTabs<TaskPeekTab>();

function TaskPeekContent({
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
    failed: questionPhase === "error",
    retry: retryQuestions
  });
  const pendingQuestions = questions.filter((question) => question.status === "open");
  const taskApprovals = page.approvals.filter((approval) => approval.item_id === item.item_id);
  const busy = useTaskStore((state) => state.busy.has(item.item_id));
  const { error, fail: setError } = useMutationState();
  const [copied, copy] = useCopy();
  const [choosingChat, setChoosingChat] = useState(false);
  const [tab, setTab] = useState<TaskPeekTab>("updates");
  const [jump, setJump] = useState<{ readonly to: "steps" | "criteria"; readonly n: number }>({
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
      activeRun: run?.running ?? false
    })
  );
  const state = meaning.state;
  const asking = meaning.kind === "actionable";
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
    item.owner === "worker" && item.status === "open" && !item.blocked
      ? item.next_attempt_at
      : null;
  const stepsDone = note.steps.filter((step) => step.done).length;
  const stopState = useTaskStore((state) => state.stops.get(item.item_id));
  const stopInFlight = stopState?.phase === "requested";
  const stopLocked = stopInFlight || stopState?.phase === "acknowledged";
  useAfterLayout(() => bodyRef.current?.scrollTo({ top: 0 }), [item.item_id]);
  useAfterLayout(() => {
    if (jump.n > 0)
      (jump.to === "steps" ? stepsRef : criteriaRef).current?.scrollIntoView({ block: "start" });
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
  const chrome = pending.length > 0 || questionPhase === "error";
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
        questionsReady={questionPhase === "ready"}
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
                    <button
                      type="button"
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
                    </button>
                  </p>
                ))}
              </section>
            )}
            {questionPhase === "error" && !questionsHeld && (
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
        <div
          id={`${panelId}-updates`}
          role="tabpanel"
          className="task-peek__panel"
          hidden={tab !== "updates"}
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
        </div>
        <div
          id={`${panelId}-note`}
          role="tabpanel"
          className="task-peek__panel"
          hidden={tab !== "note"}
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
        </div>
      </SurfaceBody>
      {error && (
        <TaskState>
          <InlineError>{error}</InlineError>
        </TaskState>
      )}
    </>
  );
}

function isSpaceChat(sessions: readonly SessionListItem[], sessionId: string): boolean {
  const chat = sessionById(sessions, sessionId);
  return chat !== undefined && isSpaceConversation(chat);
}
