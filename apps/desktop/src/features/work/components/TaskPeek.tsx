import { useId, useMemo, useRef, useState } from "react";
import { AnimatePresence } from "motion/react";
import { APPROVAL_CARD, previewMarkup } from "@arden-hq/protocol/chat";
import {
  RUN_PAGE,
  RUN_QUESTION_FILTER,
  RUN_QUESTION_STATE,
  RUN_QUESTION_STATUS
} from "@arden-hq/protocol/runs";
import {
  CRITERION_MET,
  EVENT_ITEM,
  TASK_BLOCK,
  TASK_BODY,
  TASK_CHANGE,
  TASK_NEXT_ATTEMPT,
  TASK_SPACE,
  type SpaceTask,
  type SpaceWorkPage,
  type TaskChange
} from "@arden-hq/protocol/spaces/work";
import { iconKeyForText } from "@/domain/activity/callWords";
import {
  navigateToRun,
  navigateToSession,
  navigateToTaskAnswer,
  navigateToTaskHome,
  navigateToTaskSource
} from "@/actions/navigation";
import { StepGlyph } from "@/components/domain/ActivityRows";
import { GooglePermissionIssues } from "@/components/domain/GooglePermissionIssues";
import { LoadFailure } from "@/components/domain/LoadFailure";
import { TaskApproval } from "@/components/domain/TaskApproval";
import { TaskResultContent } from "@/components/domain/TaskResultContent";
import { WikiLinks } from "@/components/domain/WikiLinks";
import {
  Briefcase,
  Calendar,
  ChevronRight,
  Clock,
  History,
  MessageSquare,
  Sparkles
} from "@/components/icons";
import { DatedEntries } from "@/components/layout/DatedEntries";
import { Card, Section, SurfaceBody, SurfaceHead } from "@/components/layout/Layout";
import { Links } from "@/components/layout/Links";
import { TaskMeaning } from "@/components/layout/TaskMeaning";
import { TaskNoteBody, TaskStep, TaskSteps } from "@/components/layout/TaskNote";
import { TaskState } from "@/components/layout/TaskState";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { BareButton, Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { FactChip, FactChips } from "@/components/ui/FactList";
import { InlineError } from "@/components/ui/InlineError";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { CONTENT_LINE, ListRow } from "@/components/ui/ListRow";
import { Markdown } from "@/components/ui/Markdown";
import { MoreRow } from "@/components/ui/PanelRows";
import { PresenceRise } from "@/components/ui/PresenceRise";
import { Skeleton } from "@/components/ui/Skeleton";
import { Spinner } from "@/components/ui/Spinner";
import { StepsRing } from "@/components/ui/StepsRing";
import { TabPanel } from "@/components/ui/TabPanels";
import { createTabs } from "@/components/ui/Tabs";
import { useFold } from "@/components/ui/useFold";
import { PeekSurface } from "@/components/workspace/PeekSurface";
import { useRetainedPeek } from "@/components/workspace/useRetainedPeek";
import { WorkspaceResizeHandle } from "@/components/workspace/WorkspaceResizeHandle";
import { criteriaOf } from "@/domain/task/criteria";
import { taskMeaning, taskViewTruth } from "@/domain/task/taskTruth";
import { useCopy } from "@/hooks/useCopy";
import { localWidth } from "@/hooks/useDragWidth";
import { useMutationState } from "@/hooks/useMutationState";
import { useRefReader } from "@/hooks/useRefReader";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { useHeldForOutage } from "@/lib/desktop/serviceScreen";
import { withCssVars } from "@/lib/dom/cssVars";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { formatRelativePastAgo } from "@/lib/format/format";
import { toggleTaskItem } from "@/lib/markdown/markdownTasks";
import { BLUR, ROUTE_FADE_TRANSITION } from "@/lib/motion/tokens";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { useQuestionScope } from "@/stores/questions";
import {
  changeTask,
  closeTaskPeek,
  stopFailure,
  stopTask,
  useTaskPage,
  useTaskStore
} from "@/stores/tasks";
import {
  evidenceLink,
  isSpaceChat,
  parseTaskNote,
  recordNextMeaning,
  stopReasonOf,
  taskBodyText,
  taskFactWords,
  taskHistoryRows,
  taskHomeName,
  taskRecord,
  taskRunChatId,
  taskRunEndedAt,
  taskRunning,
  taskRunResultText,
  TICKET_MAX,
  TICKET_REST,
  unrepeatedRunWords,
  type TaskPeekContentTo,
  type TaskPeekTab
} from "../lib/taskPeek";
import {
  TaskAgentsChip,
  TaskEvidence,
  TaskMoveChat,
  type TaskEvidenceHandle
} from "./TaskEvidence";
import { TaskPeekStateRow } from "./TaskPeekStateRow";

const { Tabs, Tab } = createTabs<TaskPeekTab>();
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
          min={TICKET_REST}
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
}) {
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
  const attachments = page.attachments.filter((a) => a.item_id === item.item_id);
  const note = useMemo(() => parseTaskNote(item.body), [item.body]);
  const criteria = criteriaOf(item.contract);
  const criteriaMet = criteria.filter((line) => line.met.kind === CRITERION_MET.met).length;
  const rules = item.contract.flatMap((line) => (line.kind === "rule" ? [line.text] : []));
  const progress = useSessionLiveStatus({
    sessionId: run?.session_id ?? null,
    runId: state === "working" && run ? taskRunChatId(run) : null
  });
  const progressIcon = progress.line ? iconKeyForText(progress.line) : null;
  const context = note.description?.split(/\n\s*\n/)[0]?.trim() || null;
  const meaningContext = context && context !== item.text.trim() ? context : null;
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
  const history = taskHistoryRows(item, events, page.comments, questions);
  const earlier = useFold(history);
  const recent = earlier.shown.map((row) => ({
    id: row.id,
    at: row.at,
    verb: row.verb,
    content: (
      <WikiLinks>
        <Markdown content={row.text} className="typeset-compact" />
      </WikiLinks>
    )
  }));
  const stopReason = stopReasonOf(item);
  const stoppedRunWords = unrepeatedRunWords(taskRunResultText(run), stopReason, result?.text);
  const saidSomething =
    history.length > 0 ||
    state === "on_hold" ||
    (state === "stopped" && (Boolean(stopReason) || stoppedRunWords !== null));
  const record = taskRecord(item);
  const latest = record ?? (result ? { text: result.text, at: result.created_at } : null);
  const runs = run?.attempt_count ?? 0;
  const endedAt = taskRunEndedAt(run);
  const next =
    item.owner === "worker" &&
    item.status === "open" &&
    item.block.kind === TASK_BLOCK.unblocked &&
    item.next_attempt.kind === TASK_NEXT_ATTEMPT.at
      ? item.next_attempt.at
      : null;
  const stepsDone = note.steps.filter((step) => step.done).length;
  const stopState = useTaskStore((s) => s.stops.get(item.item_id));
  const stopInFlight = stopState?.phase === "requested";
  const stopLocked = stopInFlight || stopState?.phase === "acknowledged";
  useAfterLayout(() => bodyRef.current?.scrollTo({ top: 0 }), [item.item_id]);
  useAfterLayout(() => {
    if (jump.n > 0)
      (jump.to === "steps" ? stepsRef : criteriaRef).current?.scrollIntoView({ block: "start" });
  }, [jump]);
  const update = async (changes: ReadonlyArray<TaskChange>) => {
    if (!mutable || busy) return;
    setError(null);
    try {
      await changeTask(item, changes);
    } catch (cause) {
      fail("Couldn’t save this change.", "change Task", cause, "Review the Task and try again.");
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
    void navigation
      .then(closeTaskPeek)
      .catch((cause: unknown) => fail("Couldn’t open the run.", "open Task run", cause));
  };
  const locked = !mutable || busy;
  const chrome = pending.length > 0 || questionPhase === LOAD_PHASE.error;
  const jumpTo = (to: TaskPeekContentTo) => {
    setTab("note");
    setJump((current) => ({ to, n: current.n + 1 }));
  };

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
        action={
          typeof meaning.action === "string" ? (
            <WikiLinks>
              <Markdown content={meaning.action} className="typeset-compact" />
            </WikiLinks>
          ) : (
            meaning.action
          )
        }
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

      <FactChips className={`flex-none mt-2.5 ${CONTENT_LINE}`} aria-label="Task facts">
        {home !== null && (
          <FactChip onClick={() => void navigateToTaskHome(item)}>
            {item.space.kind === TASK_SPACE.loose ? (
              <MessageSquare size={ICON.SM} aria-hidden />
            ) : (
              <Briefcase size={ICON.SM} aria-hidden />
            )}
            {home}
          </FactChip>
        )}
        <FactChip>
          <Calendar size={ICON.SM} aria-hidden />
          {taskFactWords.created(item.created_at)}
        </FactChip>
        {runs > 0 && run && (
          <FactChip
            detail={endedAt === null ? undefined : `Last run ${formatRelativePastAgo(endedAt)}`}
            onClick={openRun}
          >
            <History size={ICON.SM} aria-hidden />
            {taskFactWords.runs(runs)}
          </FactChip>
        )}
        {run && <TaskAgentsChip sessionId={run.session_id} />}
        {next && (
          <FactChip>
            <Clock size={ICON.SM} aria-hidden />
            {taskFactWords.next(next)}
          </FactChip>
        )}
        {item.status === "deferred" && (
          <FactChip>
            <Clock size={ICON.SM} aria-hidden />
            {taskFactWords.wakes(item.next_attempt)}
          </FactChip>
        )}
        {item.capture.basis === "inferred" && (
          <FactChip detail={item.capture.reason ?? undefined}>
            <Sparkles size={ICON.SM} aria-hidden />
            {taskFactWords.suggested}
          </FactChip>
        )}
        {note.steps.length > 0 && (
          <FactChip onClick={() => jumpTo("steps")}>
            <StepsRing done={stepsDone} total={note.steps.length} />
            {taskFactWords.steps(stepsDone, note.steps.length)}
          </FactChip>
        )}
        {criteria.length > 0 && (
          <FactChip onClick={() => jumpTo("criteria")}>
            <StepsRing done={criteriaMet} total={criteria.length} />
            {taskFactWords.criteria(criteriaMet, criteria.length)}
          </FactChip>
        )}
      </FactChips>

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
          (progress.line !== null || progressIcon) && (
            <ListRow
              as="button"
              hang
              aria-label={progress.line === null ? "Open the run in Chat" : undefined}
              aria-description="Open the run in Chat"
              tooltip="Open the run in Chat"
              onClick={openRun}
              lead={
                <BlurSwap swapKey={progressIcon ?? "none"} variant="roll" blur={BLUR.iconSwap}>
                  {progressIcon ? <StepGlyph iconKey={progressIcon} errored={false} /> : null}
                </BlurSwap>
              }
              label={
                progress.line !== null && (
                  <BlurSwap swapKey={progress.line} className="max-w-full">
                    <span className="truncate dp-running-text">
                      {progress.line}
                      {progress.stale && (
                        <>
                          {" "}
                          <small>Updating…</small>
                        </>
                      )}
                    </span>
                  </BlurSwap>
                )
              }
              end={{ kind: "chevron", node: <ChevronRight aria-hidden size={ICON.SM} /> }}
            />
          )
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
                      className="text-ink type-[inherit] font-medium underline decoration-line-strong underline-offset-[3px] cursor-default whitespace-nowrap hover:decoration-ink"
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
          {state === "on_hold" && (
            <p className="text-muted">On hold. Arden won’t check again until you resume it.</p>
          )}
          {state === "stopped" && stopReason && (
            <p className="text-muted">
              <InlineMarkup text={previewMarkup(stopReason) ?? stopReason} />
            </p>
          )}
          {state === "stopped" && stoppedRunWords && (
            <div className="text-muted">
              <WikiLinks>
                <Markdown content={stoppedRunWords} className="typeset-compact" />
              </WikiLinks>
            </div>
          )}
          {latest !== null || approvals.length > 0 ? (
            <section
              className="task-peek__result"
              style={withCssVars({ "--hang": "var(--space-2-5)" })}
              data-hangs=""
            >
              <Card>
                {latest !== null && (
                  <Section
                    label={item.status === "done" ? "Result" : "Latest update"}
                    meta={formatRelativePastAgo(latest.at)}
                    fold
                    end={{
                      kind: "text",
                      node: (
                        <Button textRole="metadata" onClick={() => void copy(latest.text)}>
                          {copied ? "Copied" : "Copy"}
                        </Button>
                      )
                    }}
                  >
                    {record !== null ? (
                      <TaskNoteBody kind="update">
                        <WikiLinks>
                          <Markdown content={record.text} className="typeset-compact" />
                        </WikiLinks>
                      </TaskNoteBody>
                    ) : (
                      result && <TaskResultContent result={result} surface="peek" />
                    )}
                  </Section>
                )}
                <GooglePermissionIssues
                  approvals={approvals.map((approval) => ({
                    toolName: approval.tool_name,
                    presentation:
                      approval.card.kind === APPROVAL_CARD.presented
                        ? approval.card.presentation
                        : null
                  }))}
                  mutable={!locked}
                />
                {approvals.map((approval) => (
                  <TaskApproval
                    key={JSON.stringify([approval.run_id, approval.tool_call_id])}
                    approval={approval}
                    mutable={!locked}
                  />
                ))}
              </Card>
            </section>
          ) : (
            !saidSomething && <p className="text-muted">No updates yet.</p>
          )}
          <TaskEvidence ref={evidence} task={item} attachments={attachments} mutable={!locked} />
          <Section label="Earlier" fold>
            <DatedEntries label="Task history" entries={recent} />
            {earlier.hidden > 0 && <MoreRow hidden={earlier.hidden} onShow={earlier.unfold} />}
          </Section>
          <TaskMoveChat
            task={item}
            mutable={!locked}
            choosing={choosingChat}
            onClose={() => setChoosingChat(false)}
          />
        </TabPanel>

        <TabPanel id={`${panelId}-note`} label="Description" kind="task" active={tab === "note"}>
          <TaskNoteBody kind="description">
            {note.description && (
              <WikiLinks>
                <Markdown content={note.description} className="typeset-compact" />
              </WikiLinks>
            )}
            {note.steps.length > 0 && (
              <TaskSteps
                ref={stepsRef}
                heading={note.stepsHeading ?? "Steps"}
                tally={
                  <>
                    {stepsDone} of {note.steps.length} done
                  </>
                }
              >
                {note.steps.map((step) => (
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
            )}
            {note.more && (
              <WikiLinks>
                <Markdown content={note.more} className="typeset-compact" />
              </WikiLinks>
            )}
            {criteria.length > 0 && (
              <TaskSteps
                ref={criteriaRef}
                heading="Done when"
                tally={
                  <>
                    {criteriaMet} of {criteria.length} met
                  </>
                }
              >
                {criteria.map((line) => {
                  const done = line.met.kind === CRITERION_MET.met;
                  const link = done ? evidenceLink(item.task_ref, line.met.evidence) : null;
                  return (
                    <TaskStep key={line.line_id} checkbox={<Checkbox checked={done} readOnly />}>
                      <WikiLinks>
                        <Markdown
                          content={link === null ? line.text : `${line.text} ${link}`}
                          className="typeset-compact"
                        />
                      </WikiLinks>
                    </TaskStep>
                  );
                })}
              </TaskSteps>
            )}
            {rules.length > 0 && (
              <WikiLinks>
                <Markdown
                  content={`#### Rules\n\n${rules.map((rule) => `- ${rule}`).join("\n")}`}
                  className="typeset-compact"
                />
              </WikiLinks>
            )}
            {!note.description &&
              note.steps.length === 0 &&
              !note.more &&
              criteria.length === 0 &&
              rules.length === 0 && <p className="text-muted">This Task has no description yet.</p>}
          </TaskNoteBody>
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
