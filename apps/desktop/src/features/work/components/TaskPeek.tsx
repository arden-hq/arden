import { useMemo, useRef, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { APPROVAL_CARD, previewMarkup } from "@arden-hq/protocol/chat";
import {
  RUN_PAGE,
  RUN_QUESTION_FILTER,
  RUN_QUESTION_STATE,
  RUN_QUESTION_STATUS
} from "@arden-hq/protocol/runs";
import type { TokenCap } from "@arden-hq/protocol/settings";
import {
  CRITERION_MET,
  EVENT_ITEM,
  isTaskUnfinished,
  TASK_BLOCK,
  TASK_BODY,
  TASK_CHANGE,
  TASK_HOLD,
  TASK_NEXT_ATTEMPT,
  TASK_SPACE,
  TASK_STATUS,
  type SpaceTask,
  type SpaceWorkPage,
  type TaskChange
} from "@arden-hq/protocol/spaces/work";
import { openAgentChat } from "@/actions/agentChat";
import {
  navigateToRun,
  navigateToSession,
  navigateToTaskAnswer,
  navigateToTaskHome,
  navigateToTaskSource
} from "@/actions/navigation";
import { AskBlock } from "@/components/domain/AskBlock";
import { GooglePermissionIssues } from "@/components/domain/GooglePermissionIssues";
import { LoadFailure } from "@/components/domain/LoadFailure";
import { SpaceName } from "@/components/domain/space-mark/SpaceName";
import { TaskApproval } from "@/components/domain/TaskApproval";
import { TaskResultContent } from "@/components/domain/TaskResultContent";
import { TaskStateGlyph } from "@/components/domain/TaskStateGlyph";
import { WikiLinks } from "@/components/domain/WikiLinks";
import { ChevronLeft, ChevronRight, UserAdd01 } from "@/components/icons";
import { DatedEntries } from "@/components/layout/DatedEntries";
import { Section, SurfaceBody, SurfaceHead } from "@/components/layout/Layout";
import { TaskNoteBody, TaskStep, TaskSteps } from "@/components/layout/TaskNote";
import {
  TaskAskCard,
  TaskBriefPreview,
  TaskBriefToggle,
  TaskCapChoiceGroup,
  TaskCollapseSlot,
  TaskEvidencePill,
  TaskHero,
  TaskHistorySection,
  TaskLiveCard,
  TaskNoticeCard,
  TaskPeekStack,
  TaskProseCard,
  TaskProseLine,
  TaskRule,
  TaskSkeletonBody,
  TaskSteerBar
} from "@/components/layout/TaskPeekLayout";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { InlineError } from "@/components/ui/InlineError";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { ListRow } from "@/components/ui/ListRow";
import { Markdown } from "@/components/ui/Markdown";
import { Skeleton } from "@/components/ui/Skeleton";
import { Spinner } from "@/components/ui/Spinner";
import { useFold } from "@/components/ui/useFold";
import { PeekSurface } from "@/components/workspace/PeekSurface";
import { useRetainedPeek } from "@/components/workspace/useRetainedPeek";
import { WorkspaceResizeHandle } from "@/components/workspace/WorkspaceResizeHandle";
import { isActiveAgentStatus } from "@/domain/run/agentStatus";
import { criteriaOf } from "@/domain/task/criteria";
import { taskEffectiveState, taskViewTruth } from "@/domain/task/taskTruth";
import { useCopy } from "@/hooks/useCopy";
import { localWidth } from "@/hooks/useDragWidth";
import { useHelperSteps } from "@/hooks/useHelperSteps";
import { useMutationState } from "@/hooks/useMutationState";
import { useRefReader } from "@/hooks/useRefReader";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { useHeldForOutage } from "@/lib/desktop/serviceScreen";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { formatRelativePastAgo } from "@/lib/format/format";
import { toggleTaskItem } from "@/lib/markdown/markdownTasks";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useSubscription } from "@/lib/react/useSubscription";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { agentsWorkingFor, selectAgentActivityRows } from "@/stores/background-agent-domain";
import { useQuestionScope } from "@/stores/questions";
import { openSpacePanel } from "@/stores/space-panel";
import {
  changeTask,
  closeTaskPeek,
  commentTask,
  setPeekShowingRequestsFor,
  stopFailure,
  stopTask,
  useTaskPage,
  useTaskStore
} from "@/stores/tasks";
import {
  evidenceLink,
  isTokenBudgetStop,
  parseTaskNote,
  sameTokenCap,
  stopKindOf,
  stopLabel,
  stopReasonOf,
  taskBodyText,
  taskHistoryRows,
  taskHomeName,
  taskRecord,
  taskRunChatId,
  taskRunning,
  taskRunResultText,
  taskSourceName,
  taskStatusSummary,
  taskStepLabel,
  taskWaitDescription,
  TICKET_MAX,
  TICKET_REST,
  tokenCapLabel,
  tokenCapUpgradeOptions,
  unrepeatedRunWords
} from "../lib/taskPeek";
import { ActivityStepRow, TaskActivityBody, type TaskActivitySubView } from "./TaskActivityView";
import { TaskEvidence, TaskFilesSection, type TaskEvidenceHandle } from "./TaskEvidence";
import { TaskPeekMenu } from "./TaskPeekMenus";

type PeekView = { readonly kind: "main" } | TaskActivitySubView;

const MAIN_VIEW: PeekView = { kind: "main" };
const LIVE_PREVIEW_STEPS = 2;
const TICKET_WIDTH = localWidth("arden.desktop.work.ticketWidth", TICKET_REST);
const documentRoot = () => document.documentElement;

export function TaskPeek(): React.JSX.Element | null {
  const itemId = useTaskStore((state) => state.peekId);
  const { shown, onExited } = useRetainedPeek(itemId);
  return shown ? (
    <TaskPeekQuery key={shown} itemId={shown} open={itemId !== null} onExited={onExited} />
  ) : null;
}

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
          min={TICKET_REST}
          max={TICKET_MAX}
          edge="start"
          label="Resize task panel"
          className="max-[900px]:hidden"
        />
        {item && page ? (
          <TaskPeekContent
            key={itemId}
            item={item}
            page={page}
            home={home}
            truth={truth}
            onRetry={retry}
          />
        ) : (
          <>
            <SurfaceHead
              title={known?.text ?? "Task"}
              onClose={closeTaskPeek}
              closeLabel="Close task panel"
            />
            <SurfaceBody kind="peek">
              {truth.kind === "loading" && <TaskSkeletonBody title={known?.text} />}
              {truth.kind === "failed" && (
                <TaskNoticeCard tone="danger">
                  <InlineError onRetry={retry}>{truth.message}</InlineError>
                </TaskNoticeCard>
              )}
              {truth.kind === "unavailable" && (
                <TaskNoticeCard>
                  <InlineError tone="muted">{truth.message}</InlineError>
                </TaskNoticeCard>
              )}
            </SurfaceBody>
          </>
        )}
      </PeekSurface>
    </div>
  );
}

function TaskPeekContent({
  item,
  page,
  home,
  truth,
  onRetry
}: {
  item: SpaceTask;
  page: SpaceWorkPage;
  home: string | null;
  truth: ReturnType<typeof taskViewTruth>;
  onRetry: () => void;
}) {
  const mutable = truth.mutable;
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
  const pendingQuestions = questions.filter((q) => q.status === RUN_QUESTION_STATUS.open);
  const taskApprovals = page.approvals.filter((a) => a.item_id === item.item_id);
  const busy = useTaskStore((state) => state.busy.has(item.item_id));
  const { error, fail: setError } = useMutationState();
  const [copied, copy] = useCopy();
  const [view, setView] = useState<PeekView>(MAIN_VIEW);
  const [briefExpanded, setBriefExpanded] = useState(false);
  const [steerDraft, setSteerDraft] = useState("");
  const [pickedCap, setPickedCap] = useState<TokenCap | null>(null);
  const evidence = useRef<TaskEvidenceHandle>(null);
  const evidenceHandle = useRefReader(evidence);
  const bodyRef = useRef<HTMLDivElement>(null);

  const origin = item.sources.find((source) => source.kind === "chat");
  const sourceName = taskSourceName(item, sessions);
  const run = page.runs.find((attempt) => attempt.item_id === item.item_id);
  const { state, asking } = taskEffectiveState({
    item,
    openQuestions: pendingQuestions.length,
    pendingApprovals: taskApprovals.length
  });
  const activeView: PeekView = run ? view : MAIN_VIEW;
  const hasRequests = pendingQuestions.length > 0 || taskApprovals.length > 0;
  useSubscription(() => {
    setPeekShowingRequestsFor(activeView.kind === "main" ? item.item_id : null);
    return () => setPeekShowingRequestsFor(null);
  }, [activeView.kind, item.item_id]);
  const result = page.results.find((entry) => entry.item_id === item.item_id);
  const events = page.events.filter(
    (event) => event.item.kind === EVENT_ITEM.item && event.item.item_id === item.item_id
  );
  const attachments = page.attachments.filter((a) => a.item_id === item.item_id);
  const note = useMemo(() => parseTaskNote(item.body), [item.body]);
  const criteria = criteriaOf(item.contract);
  const criteriaMet = criteria.filter((line) => line.met.kind === CRITERION_MET.met).length;
  const rules = item.contract.flatMap((line) => (line.kind === "rule" ? [line.text] : []));
  const progress = useSessionLiveStatus({
    sessionId: run?.session_id ?? null,
    runId: state === "working" && run ? taskRunChatId(run) : null
  });
  const helpers = useStore(
    useShallow((s) => (run ? agentsWorkingFor(selectAgentActivityRows(s), run.session_id) : []))
  );
  const workingHelpers = helpers.filter((agent) => isActiveAgentStatus(agent.status));
  const runSteps = useHelperSteps({
    childSessionId: run?.session_id ?? null,
    refreshKey: `${item.updated_at}:${progress.line ?? ""}:${run?.attempt_count ?? 0}`
  });

  const fail = (title: string, action: string, cause: unknown, refused = "Try again.") =>
    setError(`${title} ${reportActionFailure(`${action} ${item.item_id}`, cause, { refused })}`);

  const openSource = () => {
    if (!origin) return;
    void navigateToTaskSource(origin)
      .then((navigation) => {
        if (navigation.ok) closeTaskPeek();
        else setError(navigation.error);
      })
      .catch((cause: unknown) => fail("Couldn’t open the source Chat.", "open Task source", cause));
  };

  const openSpaceHome = () => {
    if (item.space.kind === TASK_SPACE.space) {
      openSpacePanel(item.space.space_id, "tasks");
      return;
    }
    void navigateToTaskHome(item)
      .then(closeTaskPeek)
      .catch((cause: unknown) => fail("Couldn’t open the Task home.", "open Task home", cause));
  };

  const openRun = () => {
    if (!run) return;
    const chatRunId = taskRunChatId(run);
    const navigation =
      chatRunId === null ? navigateToSession(run.session_id) : navigateToRun(chatRunId);
    void navigation
      .then(closeTaskPeek)
      .catch((cause: unknown) => fail("Couldn’t open the run.", "open Task run", cause));
  };

  const update = async (changes: ReadonlyArray<TaskChange>) => {
    if (!mutable || busy) return;
    setError(null);
    try {
      await changeTask(item, changes);
    } catch (cause) {
      fail("Couldn’t save this change.", "change Task", cause, "Review the Task and try again.");
    }
  };

  const stopState = useTaskStore((s) => s.stops.get(item.item_id));
  const stopInFlight = stopState?.phase === "requested";
  const stopLocked = stopInFlight || stopState?.phase === "acknowledged";

  const stop = async () => {
    if (!taskRunning(run) || stopLocked) return;
    setError(null);
    await stopTask(item);
    const failure = stopFailure(useTaskStore.getState().stops.get(item.item_id));
    if (failure !== null) setError(failure);
  };

  const sendSteer = async () => {
    const trimmed = steerDraft.trim();
    if (!mutable || busy || trimmed === "") return;
    setError(null);
    try {
      await commentTask(item.item_id, trimmed);
      setSteerDraft("");
    } catch (cause) {
      fail("Couldn’t send your note.", "steer Task", cause);
    }
  };

  useAfterLayout(() => bodyRef.current?.scrollTo({ top: 0 }), [item.item_id, view.kind]);

  const history = taskHistoryRows(item, events, page.comments, questions, sourceName);
  const earlier = useFold(history);
  const foldedSteps = useFold(note.steps);
  const foldedCriteria = useFold(criteria);
  const recentHistory = earlier.shown.map((row) => ({
    id: row.id,
    at: row.at,
    verb: row.verb,
    content:
      row.sourceChat !== undefined && origin ? (
        <span>
          {row.text}{" "}
          <Button textRole="inline" onClick={openSource}>
            {row.sourceChat}
          </Button>
        </span>
      ) : (
        <WikiLinks>
          <Markdown content={row.text} className="typeset-compact" />
        </WikiLinks>
      )
  }));

  const stopReason = stopReasonOf(item);
  const stopKind = stopKindOf(item);
  const tokenCapStopped = state === "stopped" && isTokenBudgetStop(item, stopReason);
  const capOptions = tokenCapStopped ? tokenCapUpgradeOptions(item.token_budget) : [];
  const chosenCap = pickedCap ?? capOptions[0] ?? null;
  const stoppedRunWords = unrepeatedRunWords(taskRunResultText(run), stopReason, result?.text);
  const record = taskRecord(item);
  const latest = record ?? (result ? { text: result.text, at: result.created_at } : null);
  const wakeAt = item.next_attempt.kind === TASK_NEXT_ATTEMPT.at ? item.next_attempt.at : null;
  const stepsDone = note.steps.filter((step) => step.done).length;
  const locked = !mutable || busy;
  const statusSummary = taskStatusSummary({ item, state, run, stopState });
  const waitText = state === "waiting" ? taskWaitDescription(item) : null;
  const unfinished = isTaskUnfinished(item.status);
  const liveLine = state === "working" && !progress.terminal && !asking ? progress.line : null;
  const recentSteps = runSteps.steps.slice(-LIVE_PREVIEW_STEPS);
  const lastRecentStep = recentSteps.at(-1);
  const hasBrief = Boolean(note.description || note.more || rules.length > 0);
  const briefLength = (note.description?.length ?? 0) + (note.more?.length ?? 0);
  const briefLong =
    briefLength > 180 || (note.more !== null && note.more !== "") || rules.length > 0;
  const briefDefaultOpen = !briefLong || (latest === null && state !== "working" && !asking);
  const showFullBrief = briefDefaultOpen || briefExpanded;

  const selectedHelper =
    activeView.kind === "helper" ||
    (activeView.kind === "step" && activeView.childSessionId !== null)
      ? helpers.find((agent) => agent.childSessionId === activeView.childSessionId)
      : undefined;

  const backButton = (onClick: () => void) => (
    <Button iconOnly variant="ghost" aria-label="Back" title="Back" onClick={onClick}>
      <ChevronLeft size={ICON.SM} />
    </Button>
  );

  let head: ReactNode;
  if (activeView.kind === "main") {
    head = (
      <SurfaceHead
        back={
          home !== null ? (
            <Button variant="ghost" size="sm" aria-label={`Open ${home}`} onClick={openSpaceHome}>
              {item.space.kind === TASK_SPACE.space ? (
                <SpaceName spaceKey={item.space.space_id}>{home}</SpaceName>
              ) : (
                home
              )}
            </Button>
          ) : undefined
        }
        title={home === null ? "Task" : undefined}
        actions={
          <>
            {truth.kind === "refreshing" && <Spinner label="Refreshing Task" />}
            <TaskPeekMenu
              item={item}
              state={state}
              run={run}
              locked={locked}
              stopLocked={stopLocked}
              update={update}
              stop={stop}
              openSource={openSource}
              openActivity={() => setView({ kind: "activity" })}
              openRun={openRun}
              addFile={() => evidenceHandle()?.pick()}
            />
          </>
        }
        onClose={closeTaskPeek}
        closeLabel="Close task panel"
      />
    );
  } else if (activeView.kind === "activity") {
    head = (
      <SurfaceHead
        back={backButton(() => setView(MAIN_VIEW))}
        title="Activity"
        actions={
          run && (
            <Button size="xs" variant="ghost" onClick={openRun}>
              Transcript
            </Button>
          )
        }
        onClose={closeTaskPeek}
        closeLabel="Close task panel"
      />
    );
  } else if (activeView.kind === "helper") {
    head = (
      <SurfaceHead
        back={backButton(() => setView({ kind: "activity" }))}
        title={selectedHelper?.command ?? "Helper"}
        actions={
          selectedHelper && (
            <Button size="xs" variant="ghost" onClick={() => openAgentChat(selectedHelper)}>
              Open chat
            </Button>
          )
        }
        onClose={closeTaskPeek}
        closeLabel="Close task panel"
      />
    );
  } else {
    const parentChild = activeView.childSessionId;
    head = (
      <SurfaceHead
        back={backButton(() =>
          setView(
            parentChild === null
              ? { kind: "activity" }
              : { kind: "helper", childSessionId: parentChild }
          )
        )}
        title={activeView.title}
        onClose={closeTaskPeek}
        closeLabel="Close task panel"
      />
    );
  }

  let primaryAction: ReactNode = null;
  if (taskRunning(run)) {
    primaryAction = (
      <Button
        size="sm"
        variant="quiet"
        disabled={stopLocked}
        aria-live="polite"
        aria-busy={stopInFlight ? true : undefined}
        onClick={() => void stop()}
      >
        {stopLabel(stopInFlight, stopState)}
      </Button>
    );
  } else if (state === "on_hold" && item.hold.kind === TASK_HOLD.held && !asking) {
    primaryAction = (
      <Button
        size="sm"
        variant="quiet"
        disabled={locked || questionPhase !== LOAD_PHASE.ready}
        onClick={() =>
          void update([{ kind: TASK_CHANGE.block, block: { kind: TASK_BLOCK.unblocked } }])
        }
      >
        Resume
      </Button>
    );
  } else if ((state === "waiting" || state === "deferred") && item.owner === "worker" && !asking) {
    primaryAction = (
      <Button
        size="sm"
        variant="quiet"
        disabled={locked}
        onClick={() =>
          void update([
            ...(item.status === TASK_STATUS.deferred
              ? [{ kind: TASK_CHANGE.status, status: TASK_STATUS.open } as const]
              : []),
            { kind: TASK_CHANGE.block, block: { kind: TASK_BLOCK.unblocked } },
            {
              kind: TASK_CHANGE.next_attempt,
              next_attempt: { kind: TASK_NEXT_ATTEMPT.at, at: new Date().toISOString() }
            }
          ])
        }
      >
        Check now
      </Button>
    );
  } else if (state === "stopped" && !tokenCapStopped && item.owner === "worker" && !asking) {
    primaryAction = (
      <Button
        size="sm"
        variant="quiet"
        disabled={locked || wakeAt !== null}
        onClick={() =>
          void update([
            {
              kind: TASK_CHANGE.next_attempt,
              next_attempt: { kind: TASK_NEXT_ATTEMPT.at, at: new Date().toISOString() }
            }
          ])
        }
      >
        {wakeAt !== null ? "Retry scheduled" : "Retry"}
      </Button>
    );
  } else if (state === "done" || state === "cancelled") {
    primaryAction = (
      <Button
        size="sm"
        variant="quiet"
        disabled={locked}
        onClick={() => void update([{ kind: TASK_CHANGE.status, status: TASK_STATUS.open }])}
      >
        Reopen
      </Button>
    );
  }

  const updateMeta =
    latest !== null && formatRelativePastAgo(latest.at) !== statusSummary.meta
      ? formatRelativePastAgo(latest.at)
      : undefined;

  return (
    <>
      {head}
      <SurfaceBody kind="peek" ref={bodyRef}>
        {activeView.kind !== "main" && run ? (
          <TaskActivityBody
            sessionId={run.session_id}
            view={activeView}
            liveLine={liveLine}
            helpers={helpers}
            steps={runSteps}
            onOpenHelper={(childSessionId) => setView({ kind: "helper", childSessionId })}
            onOpenStep={(step, childSessionId) =>
              setView({
                kind: "step",
                stepId: step.id,
                childSessionId,
                title: taskStepLabel(step)
              })
            }
          />
        ) : (
          <TaskPeekStack>
            <TaskHero
              title={item.text}
              glyph={
                <TaskStateGlyph
                  state={stopState?.phase === "acknowledged" ? "working" : state}
                  danger={stopKind !== "restart" && stopKind !== "cancelled"}
                />
              }
              label={statusSummary.label}
              meta={statusSummary.meta}
              action={primaryAction}
            />

            {truth.kind === "stale" && (
              <TaskNoticeCard tone="warn">
                <InlineError onRetry={onRetry}>{truth.message}</InlineError>
              </TaskNoticeCard>
            )}

            {hasRequests && (
              <>
                {pendingQuestions.map((question) => (
                  <TaskAskCard key={question.question_id}>
                    <AskBlock
                      question={question}
                      task={item}
                      head={false}
                      mutable={!locked}
                      trail={
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => {
                            void navigateToTaskAnswer(question)
                              .then((opened) => {
                                if (opened) closeTaskPeek();
                              })
                              .catch((cause: unknown) =>
                                fail("Couldn’t open the chat.", "open Task question", cause)
                              );
                          }}
                        >
                          View in chat
                        </Button>
                      }
                    />
                  </TaskAskCard>
                ))}
                <GooglePermissionIssues
                  approvals={taskApprovals.map((approval) => ({
                    toolName: approval.tool_name,
                    presentation:
                      approval.card.kind === APPROVAL_CARD.presented
                        ? approval.card.presentation
                        : null
                  }))}
                  mutable={!locked}
                />
                {taskApprovals.map((approval) => (
                  <TaskAskCard key={JSON.stringify([approval.run_id, approval.tool_call_id])}>
                    <TaskApproval approval={approval} mutable={!locked} />
                  </TaskAskCard>
                ))}
              </>
            )}

            {!hasRequests && state === "needs_you" && questionPhase === LOAD_PHASE.loading && (
              <Skeleton height="4rem" />
            )}

            {questionPhase === LOAD_PHASE.error && !questionsHeld && (
              <LoadFailure kind="questions" onRetry={retryQuestions} />
            )}

            <TaskCollapseSlot
              open={
                state === "working" &&
                Boolean(run) &&
                !asking &&
                (liveLine !== null || recentSteps.length > 0 || helpers.length > 0)
              }
            >
              <TaskLiveCard
                footer={
                  <ListRow
                    as="button"
                    quiet
                    lead={<UserAdd01 size={ICON.XS} aria-hidden className="text-muted" />}
                    label={
                      workingHelpers.length > 0
                        ? `${workingHelpers.length} ${workingHelpers.length === 1 ? "helper" : "helpers"} working`
                        : "Activity"
                    }
                    meta={
                      runSteps.steps.length > 0
                        ? `${runSteps.steps.length} ${runSteps.steps.length === 1 ? "step" : "steps"}`
                        : undefined
                    }
                    end={{ kind: "chevron", node: <ChevronRight size={ICON.SM} aria-hidden /> }}
                    onClick={() => setView({ kind: "activity" })}
                  />
                }
              >
                {recentSteps.map((step) => (
                  <ActivityStepRow
                    key={step.id}
                    item={step}
                    quietMotion
                    onOpen={() =>
                      setView({
                        kind: "step",
                        stepId: step.id,
                        childSessionId: null,
                        title: taskStepLabel(step)
                      })
                    }
                  />
                ))}
                {liveLine !== null &&
                  (lastRecentStep === undefined || taskStepLabel(lastRecentStep) !== liveLine) && (
                    <ListRow
                      as="button"
                      lead={
                        <span
                          className="inline-grid place-items-center size-3.5 flex-none"
                          aria-hidden
                        >
                          <span className="size-1.5 rounded-full bg-accent" />
                        </span>
                      }
                      label={
                        <span className="truncate font-medium text-ink dp-running-text">
                          {liveLine}
                          {progress.stale && (
                            <>
                              {" "}
                              <small>Updating…</small>
                            </>
                          )}
                        </span>
                      }
                      onClick={() => setView({ kind: "activity" })}
                    />
                  )}
              </TaskLiveCard>
            </TaskCollapseSlot>

            <TaskCollapseSlot open={tokenCapStopped && chosenCap !== null}>
              <TaskNoticeCard
                tone="danger"
                actions={
                  <TaskCapChoiceGroup
                    choices={capOptions.map((option) => {
                      const selected = chosenCap !== null && sameTokenCap(option, chosenCap);
                      return (
                        <Button
                          key={tokenCapLabel(option)}
                          size="xs"
                          variant={selected ? "secondary" : "quiet"}
                          disabled={locked}
                          onClick={() => setPickedCap(option)}
                        >
                          {tokenCapLabel(option)}
                        </Button>
                      );
                    })}
                    action={
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={locked || chosenCap === null}
                        onClick={() => {
                          if (chosenCap === null) return;
                          void update([
                            { kind: TASK_CHANGE.token_budget, token_budget: chosenCap }
                          ]);
                        }}
                      >
                        Raise and resume
                      </Button>
                    }
                  />
                }
              >
                <p>Arden used the {tokenCapLabel(item.token_budget)} token cap.</p>
              </TaskNoticeCard>
            </TaskCollapseSlot>

            <TaskCollapseSlot
              open={
                state === "stopped" && !tokenCapStopped && Boolean(stopReason || stoppedRunWords)
              }
            >
              <TaskNoticeCard tone="danger">
                {stopReason && (
                  <p className="font-medium text-ink">
                    <InlineMarkup text={previewMarkup(stopReason) ?? stopReason} />
                  </p>
                )}
                {stoppedRunWords && (
                  <div className="text-ink-soft">
                    <WikiLinks>
                      <Markdown content={stoppedRunWords} className="typeset-compact" />
                    </WikiLinks>
                  </div>
                )}
              </TaskNoticeCard>
            </TaskCollapseSlot>

            {state === "on_hold" && (
              <TaskProseLine>Paused. Arden won’t check again until you resume it.</TaskProseLine>
            )}

            {waitText !== null && <TaskProseLine>{waitText}.</TaskProseLine>}

            {latest !== null && (
              <Section
                label={item.status === "done" ? "Result" : "Latest update"}
                foot={updateMeta ? `Updated ${updateMeta}` : undefined}
                end={{
                  kind: "text",
                  node: (
                    <Button textRole="metadata" onClick={() => void copy(latest.text)}>
                      {copied ? "Copied" : "Copy"}
                    </Button>
                  )
                }}
              >
                <TaskProseCard>
                  {record !== null ? (
                    <TaskNoteBody kind="update">
                      <WikiLinks>
                        <Markdown content={record.text} className="typeset-compact" />
                      </WikiLinks>
                    </TaskNoteBody>
                  ) : (
                    result && <TaskResultContent result={result} surface="peek" />
                  )}
                </TaskProseCard>
              </Section>
            )}

            <TaskFilesSection
              attachments={attachments}
              onOpen={(attachment) => evidenceHandle()?.open(attachment)}
              onDownload={(attachment) => evidenceHandle()?.download(attachment)}
            />

            {note.steps.length > 0 && (
              <>
                <TaskRule />
                <Section
                  label={note.stepsHeading ?? "Steps"}
                  meta={`${stepsDone} of ${note.steps.length}`}
                >
                  <TaskSteps
                    more={
                      foldedSteps.hidden > 0
                        ? { hidden: foldedSteps.hidden, onShow: foldedSteps.unfold }
                        : undefined
                    }
                  >
                    {foldedSteps.shown.map((step) => (
                      <TaskStep
                        key={step.index}
                        checkbox={
                          <Checkbox
                            data-task-index={step.index}
                            checked={step.done}
                            disabled={locked}
                            onChange={(checked) =>
                              void update([
                                {
                                  kind: TASK_CHANGE.body,
                                  body: {
                                    kind: TASK_BODY.detailed,
                                    text: toggleTaskItem(
                                      taskBodyText(item.body) ?? "",
                                      step.index,
                                      checked
                                    )
                                  }
                                }
                              ])
                            }
                          />
                        }
                      >
                        <WikiLinks>
                          <Markdown content={step.text} className="typeset-compact" />
                        </WikiLinks>
                      </TaskStep>
                    ))}
                  </TaskSteps>
                </Section>
              </>
            )}

            {criteria.length > 0 && (
              <>
                <TaskRule />
                <Section label="Done when" meta={`${criteriaMet} of ${criteria.length} met`}>
                  <TaskSteps
                    more={
                      foldedCriteria.hidden > 0
                        ? { hidden: foldedCriteria.hidden, onShow: foldedCriteria.unfold }
                        : undefined
                    }
                  >
                    {foldedCriteria.shown.map((line) => {
                      const done = line.met.kind === CRITERION_MET.met;
                      const link = done ? evidenceLink(item.task_ref, line.met.evidence) : null;
                      return (
                        <TaskStep
                          key={line.line_id}
                          checkbox={<Checkbox checked={done} readOnly />}
                          end={
                            link !== null ? (
                              <TaskEvidencePill>
                                <WikiLinks>
                                  <Markdown content={link} className="typeset-compact" />
                                </WikiLinks>
                              </TaskEvidencePill>
                            ) : undefined
                          }
                        >
                          <WikiLinks>
                            <Markdown content={line.text} className="typeset-compact" />
                          </WikiLinks>
                        </TaskStep>
                      );
                    })}
                  </TaskSteps>
                </Section>
              </>
            )}

            {hasBrief && (
              <Section label="Brief">
                <TaskProseCard>
                  <TaskNoteBody kind="description">
                    <TaskBriefPreview expanded={showFullBrief}>
                      {note.description && (
                        <WikiLinks>
                          <Markdown content={note.description} className="typeset-compact" />
                        </WikiLinks>
                      )}
                      {note.more && (
                        <WikiLinks>
                          <Markdown content={note.more} className="typeset-compact" />
                        </WikiLinks>
                      )}
                      {rules.length > 0 && (
                        <WikiLinks>
                          <Markdown
                            content={`#### Rules\n\n${rules.map((rule) => `- ${rule}`).join("\n")}`}
                            className="typeset-compact"
                          />
                        </WikiLinks>
                      )}
                    </TaskBriefPreview>
                  </TaskNoteBody>
                  {!briefDefaultOpen && (
                    <TaskBriefToggle
                      expanded={briefExpanded}
                      onToggle={() => setBriefExpanded((current) => !current)}
                    />
                  )}
                </TaskProseCard>
              </Section>
            )}

            {history.length > 0 && (
              <>
                <TaskRule />
                <TaskHistorySection label="History" meta={String(history.length)}>
                  <DatedEntries
                    label="Task history"
                    entries={recentHistory}
                    more={
                      earlier.hidden > 0
                        ? { hidden: earlier.hidden, onShow: earlier.unfold }
                        : undefined
                    }
                  />
                </TaskHistorySection>
              </>
            )}

            {!unfinished && error && (
              <TaskNoticeCard tone="danger">
                <InlineError>{error}</InlineError>
              </TaskNoticeCard>
            )}
          </TaskPeekStack>
        )}
      </SurfaceBody>

      <TaskEvidence ref={evidence} task={item} attachments={attachments} mutable={!locked} />

      {unfinished && (activeView.kind === "main" || activeView.kind === "activity") && (
        <TaskSteerBar
          value={steerDraft}
          onValueChange={setSteerDraft}
          onSend={() => void sendSteer()}
          onAttach={() => evidenceHandle()?.pick()}
          disabled={!mutable}
          busy={busy}
          error={error}
        />
      )}
    </>
  );
}
