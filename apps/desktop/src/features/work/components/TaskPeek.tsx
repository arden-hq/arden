import { GooglePermissionIssues } from "@/components/domain/GooglePermissionIssues";
import { useMutationState } from "@/hooks/useMutationState";
import { Card, Links, Section, SurfaceBody, SurfaceHead } from "@/components/layout/Layout";
import { LoadFailure } from "@/components/domain/LoadFailure";
import { CONTENT_LINE } from "@/components/ui/ListRow";
import { useCopy } from "@/hooks/useCopy";
import { useRefReader } from "@/hooks/useRefReader";
import { AnimatePresence } from "motion/react";
import { Skeleton } from "@/components/ui/Skeleton";
import { Spinner } from "@/components/ui/Spinner";
import { ROUTE_FADE_TRANSITION } from "@/lib/motion/tokens";
import { PresenceRise } from "@/components/ui/PresenceRise";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { previewMarkup } from "@arden-hq/protocol/chat";
import type {
  SpaceTask,
  SpaceWorkPage,
  UpdateSpaceTaskPatch
} from "@arden-hq/protocol/spaces/work";
import { History, MessageSquare, MoreHorizontal } from "@/components/icons";
import { MoreRow } from "@/components/ui/PanelRows";
import { useFold } from "@/components/ui/useFold";
import { WorkspaceResizeHandle } from "@/components/workspace/WorkspaceResizeHandle";
import { localWidth } from "@/hooks/useDragWidth";
import { PeekSurface } from "@/components/workspace/PeekSurface";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { NestedViews } from "@/components/ui/NestedViews";
import { ContextMenuRows } from "@/components/ui/ContextMenuRows";
import { contextMenuViews } from "@/components/ui/contextMenuViews";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Markdown } from "@/components/ui/Markdown";
import { WikiLinks } from "@/components/domain/WikiLinks";
import { createTabs } from "@/components/ui/Tabs";
import { useQuestionScope } from "@/stores/questions";
import { useHeldForOutage } from "@/lib/desktop/serviceScreen";
import {
  changeTask,
  closeTaskPeek,
  stopFailure,
  stopTask,
  useTaskPage,
  useTaskStore
} from "@/stores/tasks";
import { useStore } from "@/stores";
import { isSpaceConversation } from "@/domain/chat/sessionPresentation";
import { sessionById } from "@/stores/session-sets";
import type { SessionListItem } from "@/api/types";
import {
  navigateToRun,
  navigateToSession,
  navigateToTaskSource,
  navigateToTaskAnswer
} from "@/actions/navigation";
import { STATE_LABEL, WAIT_TITLE, stateTone, waitOf } from "@/domain/work/workState";
import { taskMeaning, taskViewTruth } from "@/domain/task/taskTruth";
import { formatRelativePast } from "@/lib/format/format";
import { ICON } from "@/lib/theme/icons";
import { toggleTaskItem } from "@/lib/markdown/markdownTasks";
import { iconKeyForText } from "@arden-hq/protocol/views";
import { TaskEvidence, type TaskEvidenceHandle } from "./TaskEvidence";
import { HistoryList } from "./HistoryList";
import { TaskApproval } from "@/components/domain/TaskApproval";
import { TaskMoveChat } from "./TaskMoveChat";
import { TaskResultContent } from "@/components/domain/TaskResultContent";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { taskMenuEntries } from "@/actions/taskMenu";
import "@/features/work/task-chat.css";
import { parseTaskNote, unrepeatedRunWords } from "@/features/work/lib/taskNote";
import {
  recordNextMeaning,
  taskFacts,
  taskLiveLine,
  taskNoteSection,
  taskLatestUpdate,
  taskRecord,
  taskTokenCapChoices,
  taskWakeForm
} from "./TaskPeekSections";
import { StateMark, TaskPeekRule } from "./TaskPeekParts";
import {
  stopLabel,
  type TaskHistoryRow,
  taskHistoryRows,
  taskHomeName
} from "@/features/work/components/taskPeekText";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { TaskState } from "@/components/layout/TaskState";
import { InlineError } from "@/components/ui/InlineError";

export function TaskPeek() {
  const itemId = useTaskStore((state) => state.peekId);
  const [retainedId, setRetainedId] = useState(itemId);
  const exitFrame = useRef<number | null>(null);
  useEffect(() => {
    if (!itemId) return;
    if (exitFrame.current !== null) {
      cancelAnimationFrame(exitFrame.current);
      exitFrame.current = null;
    }
    // oxlint-disable-next-line react-hooks-js/set-state-in-effect -- cancels the exit frame in the same step; split, the frame could fire between them
    setRetainedId(itemId);
  }, [itemId]);
  useEffect(
    () => () => {
      if (exitFrame.current !== null) cancelAnimationFrame(exitFrame.current);
    },
    []
  );
  const shown = itemId ?? retainedId;
  return shown ? (
    <TaskPeekQuery
      key={shown}
      itemId={shown}
      open={itemId !== null}
      onExited={() => {
        exitFrame.current = requestAnimationFrame(() => {
          exitFrame.current = null;
          setRetainedId(null);
        });
      }}
    />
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
        className="task-peek work-ticket absolute"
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
}) {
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
  const [wakeDate, setWakeDate] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuDepth, setMenuDepth] = useState(0);
  const [copied, copy] = useCopy();
  const [choosingChat, setChoosingChat] = useState(false);
  const [tab, setTab] = useState<TaskPeekTab>("updates");
  const [jump, setJump] = useState<{ readonly to: "steps" | "criteria"; readonly n: number }>({
    to: "steps",
    n: 0
  });
  const panelId = useId();
  const menuTrigger = useRef<HTMLButtonElement>(null);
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
  const wait = state === "needs_you" ? "you" : waitOf(item);
  const result = page.results.find((entry) => entry.item_id === item.item_id);
  const events = page.events.filter((event) => event.item_id === item.item_id);
  const attachments = page.attachments.filter((attachment) => attachment.item_id === item.item_id);
  const note = useMemo(() => parseTaskNote(item.body), [item.body]);
  const progress = useSessionLiveStatus({
    sessionId: run?.session_id ?? null,
    runId: state === "working" ? (run?.chat_run_id ?? null) : null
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
    state === "on_hold" ||
    (state === "stopped" && (Boolean(item.stop_reason) || stoppedRunWords !== null));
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
  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [item.item_id]);
  useEffect(() => {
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
    if (!run?.running || stopInFlight || stopState?.phase === "acknowledged") return;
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
  const menuEntries = taskMenuEntries({
    item,
    state,
    running: Boolean(run?.running) && !stopInFlight && stopState?.phase !== "acknowledged",
    surface: "peek",
    mutable: mutable && !busy,
    handlers: {
      change: (patch) => void update(patch),
      stop: () => void stop(),
      openSource
    },
    local: [
      {
        id: "move",
        label: "Move to chat…",
        disabled: !mutable || busy,
        run: () => {
          setTab("updates");
          setChoosingChat(true);
        }
      },
      {
        id: "add-file",
        label: "Add file",
        disabled: !mutable || busy,
        run: () => {
          setTab("note");
          evidenceHandle()?.pick();
        }
      },
      {
        id: "wake",
        label: item.next_attempt_at ? "Change wake date" : "Set wake date",
        disabled: !mutable || busy,
        keepOpen: true,
        run: () => {
          const date = item.next_attempt_at ? new Date(item.next_attempt_at) : null;
          setWakeDate(
            date
              ? new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
                  .toISOString()
                  .slice(0, 16)
              : ""
          );
        }
      },
      {
        id: "token-cap",
        label: "Token cap",
        disabled: !mutable || busy,
        keepOpen: true,
        run: () => undefined
      }
    ]
  });
  const chrome = pending.length > 0 || questionPhase === "error";
  const wakeForm = taskWakeForm({
    wakeDate,
    setWakeDate,
    hasDate: item.next_attempt_at !== null,
    locked: !mutable || busy,
    invalid: () => setError("Choose a future wake date."),
    save: (timestamp) => {
      void update({
        next_attempt_at: new Date(timestamp).toISOString(),
        ...(item.status === "deferred" ? {} : { status: "deferred" })
      });
      setMenuOpen(false);
    },
    remove: () => {
      void update({ next_attempt_at: null });
      setMenuOpen(false);
    }
  });
  const setCap = (next: number | null) => {
    setMenuOpen(false);
    if (next !== item.token_budget) void update({ token_budget: next });
  };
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
            {/* The two chats a Task has: the one it came from, and the one its
            runs work in (its latest run), so a Task in the background is one
            click from its worker chat (owner feedback 2026-10-24, item 23). */}
            <p className="task-peek__meaning-next">
              <span className="task-peek__meaning-label">Next</span>
              <span>
                {meaning.actor && <strong className="mr-1.5">{meaning.actor}</strong>}
                {meaning.action}
              </span>
            </p>
          </div>
        </Card>
        {/* The two chats a Task has: the one it came from, and the one its
            runs work in (its latest run), so a Task in the background is one
            click from its worker chat (owner feedback 2026-10-24, item 23). */}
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
      {/* The standing facts as chips, the Space page's idiom: the label lives in the tooltip. */}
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
      <div
        className={`task-peek__state ${CONTENT_LINE}`}
        data-line=""
        data-state={state}
        data-stop={item.stop_kind ?? undefined}
      >
        {/* The state is the one pill: tinted when it waits on someone, its
            words alone otherwise (ghost); the tone says how it stands. */}
        {wait ? (
          <Badge tone="warn" size="lg" icon={<StateMark />}>
            {state === "needs_you" ? STATE_LABEL.needs_you : WAIT_TITLE[wait]}
            <small>{formatRelativePast(item.updated_at)}</small>
          </Badge>
        ) : (
          <Badge
            tone={stateTone(state, item.stop_kind)}
            size="lg"
            variant="ghost"
            icon={<StateMark state={state} />}
          >
            {STATE_LABEL[state]}
            <small>
              {formatRelativePast(
                run?.running
                  ? (run.started_at ?? item.updated_at)
                  : (item.completed_at ?? item.updated_at)
              )}
            </small>
          </Badge>
        )}
        <span className="task-peek__grow" />
        {state === "on_hold" && item.hold !== null && !asking && (
          <Button
            size="sm"
            variant="ghost"
            disabled={!mutable || busy || questionPhase !== "ready"}
            onClick={() => void update({ blocked: false })}
          >
            Resume Task
          </Button>
        )}
        {state === "stopped" && item.owner === "worker" && !asking && (
          <Button
            size="sm"
            variant="ghost"
            disabled={!mutable || busy || item.next_attempt_at !== null}
            onClick={() => void update({ next_attempt_at: new Date().toISOString() })}
          >
            {item.next_attempt_at ? "Retry scheduled" : "Retry"}
          </Button>
        )}
        {run?.running && (
          <Button
            size="sm"
            variant="ghost"
            className="task-peek__stop"
            data-stop-phase={stopState?.phase}
            disabled={stopInFlight || stopState?.phase === "acknowledged"}
            aria-live="polite"
            aria-busy={stopInFlight ? true : undefined}
            onClick={() => void stop()}
          >
            {stopLabel(stopInFlight, stopState)}
          </Button>
        )}
        <Button
          iconOnly
          ref={menuTrigger}
          aria-label="More Task actions"
          title="More"
          active={menuOpen}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <MoreHorizontal size={ICON.MD} />
        </Button>
        <AnchoredPopover
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          anchor={menuTrigger}
          align="end"
          variant="menu"
          ariaLabel="Task actions"
          className="task-menu"
          {...(menuDepth > 0 ? { role: "dialog" as const } : {})}
        >
          <NestedViews
            onDepthChange={setMenuDepth}
            views={[
              {
                id: "wake",
                title: item.next_attempt_at ? "Change wake date" : "Set wake date",
                kind: "menu-form",
                render: () => wakeForm
              },
              {
                id: "token-cap",
                title: "Token cap",
                kind: "menu-form",
                render: (openView) => (
                  <ContextMenuRows
                    entries={taskTokenCapChoices({
                      cap: item.token_budget,
                      locked: !mutable || busy,
                      setCap
                    })}
                    onClose={() => setMenuOpen(false)}
                    openView={openView}
                  />
                )
              },
              ...contextMenuViews(menuEntries, { onClose: () => setMenuOpen(false) })
            ]}
          >
            {(openView) => (
              <div className="w-[188px]">
                <ContextMenuRows
                  entries={menuEntries}
                  onClose={() => setMenuOpen(false)}
                  openView={openView}
                />
              </div>
            )}
          </NestedViews>
        </AnchoredPopover>
      </div>
      {/* The live line sits under the state word: the ring says the state, the
          tool glyph the operation. It draws only when it has an operation of
          its own to name — with neither a line nor a tool glyph it repeated
          the state word under its own spinner, so a run that had not reported
          yet said "Working" twice. The state row above already carries the
          word, the elapsed time and Stop, and the Worker chat door opens the run. */}
      {state === "working" &&
        !progress.terminal &&
        run &&
        !asking &&
        (progress.line !== null || progressIcon) &&
        taskLiveLine({ progress, progressIcon, openRun })}
      {/* What Arden asks stands above the tabs, never inside one. */}
      <AnimatePresence initial={false}>
        {chrome && <TaskPeekRule key="rule" />}
        {/* The asks band: it rises in when a question opens or a date is being
            set, and dissolves when the band clears. Its controls stop taking
            clicks the moment it starts leaving. */}
        {chrome && (
          <PresenceRise
            key="asks"
            className={`task-peek__asks ${CONTENT_LINE}`}
            enter={ROUTE_FADE_TRANSITION}
          >
            {pending.length > 0 && (
              <section className="task-peek__ask">
                {/* The peek carries the state, not the answer: every ask is
                  answered in the Space chat, or the Task's own chat when it
                  has no Space (D18). Each open question is one line here,
                  with the door. */}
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
                      {/* Named by the chat the door opens: where the question shows. */}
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
      {/* Updates | Description: the shared pill tabs. */}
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
          {state === "on_hold" && (
            <p className="task-peek__muted">
              On hold. Arden won’t check again until you resume it.
            </p>
          )}
          {state === "stopped" && item.stop_reason && (
            <p className="task-peek__muted">
              <InlineMarkup text={previewMarkup(item.stop_reason) ?? item.stop_reason} />
            </p>
          )}
          {state === "stopped" && stoppedRunWords && (
            <div className="task-peek__muted">
              <WikiLinks>
                <Markdown content={stoppedRunWords} className="typeset-compact" />
              </WikiLinks>
            </div>
          )}
          {latest !== null || approvals.length > 0 ? (
            <section className="task-peek__result" data-hangs="">
              {latest !== null &&
                taskLatestUpdate({
                  title: item.status === "done" ? "Result" : "Latest update",
                  at: latest.at,
                  copied,
                  onCopy: () => void copy(latest.text),
                  body:
                    record !== null ? (
                      <div className="task-peek__note">
                        <WikiLinks>
                          <Markdown content={record.text} className="typeset-compact" />
                        </WikiLinks>
                      </div>
                    ) : (
                      result && <TaskResultContent result={result} surface="peek" />
                    )
                })}
              <GooglePermissionIssues
                approvals={approvals.map((approval) => ({
                  toolName: approval.tool_name,
                  presentation: approval.presentation
                }))}
                mutable={mutable}
              />
              {approvals.map((approval) => (
                <TaskApproval
                  key={JSON.stringify([approval.run_id, approval.tool_call_id])}
                  approval={approval}
                  mutable={mutable}
                />
              ))}
              {/* The run that wrote this result opens from the Worker chat door
                  above; a second door here went to the same chat. */}
            </section>
          ) : (
            !saidSomething && <p className="task-peek__muted">No updates yet.</p>
          )}
          {/* The Task's files (a run's report) sit under the result that links them. */}
          <TaskEvidence
            ref={evidence}
            task={item}
            attachments={attachments}
            mutable={mutable && !busy}
          />
          <Section label="Earlier" fold>
            <HistoryList entries={recent} />
            {earlier.hidden > 0 && <MoreRow hidden={earlier.hidden} onShow={earlier.unfold} />}
          </Section>
          <TaskMoveChat
            task={item}
            mutable={mutable && !busy}
            choosing={choosingChat}
            onClose={() => setChoosingChat(false)}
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
            locked: !mutable || busy,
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
