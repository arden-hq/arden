import { useMemo, useState, type ReactNode } from "react";
import { AUTOMATION_STATE_WORDS, automationState } from "@arden-hq/protocol/automations";
import type { SpaceDetail } from "@arden-hq/protocol/spaces";
import {
  RUN_REF,
  TASK_NEXT_ATTEMPT,
  TASK_RUN,
  type SpaceWorkPage
} from "@arden-hq/protocol/spaces/work";
import { countOf } from "@arden-hq/std/count";
import { putInComposer } from "@/actions/composer";
import { navigateToAutomations, navigateToSpace, navigateToTaskSource } from "@/actions/navigation";
import { taskMenuEntries, type TaskMenuHandlers } from "@/actions/taskMenu";
import { conversationSessionIdOf, type SpaceTask } from "@/api/spaces";
import type { Automation } from "@/api/types";
import { automationTriggerIcon } from "@/components/domain/automationTriggerIcon";
import { LoadFailure } from "@/components/domain/LoadFailure";
import { usePreview } from "@/components/domain/preview/usePreview";
import { TaskStateGlyph } from "@/components/domain/TaskStateGlyph";
import { ChevronDown, ChevronRight, ChevronUp, Plus } from "@/components/icons";
import { ListLoading } from "@/components/layout/ListState";
import { SpaceFocalCard, SpaceOpenSection } from "@/components/layout/SpacePeekLayout";
import { Button } from "@/components/ui/Button";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { ListRow } from "@/components/ui/ListRow";
import { useRowMenu } from "@/components/ui/rowMenu";
import { Skeleton } from "@/components/ui/Skeleton";
import { StatusMark } from "@/components/ui/StatusMark";
import { railDot } from "@/components/workspace/RailDot";
import { automationScheduleLabel } from "@/domain/automation/automationLabels";
import { byState, STATE_LABEL, stateOf, taskListGroup } from "@/domain/work/workState";
import { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import { LOAD_PHASE, type RemotePhase } from "@/lib/data/loadView";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { formatRelativeFromNow } from "@/lib/format/format";
import { ICON } from "@/lib/theme/icons";
import { showNotice } from "@/lib/toast/toast";
import { useStore } from "@/stores";
import { selectAtSpaceHome } from "@/stores/session-space";
import { changeTask, openTaskPeek, stopFailure, stopTask, useTaskStore } from "@/stores/tasks";

const TASKS_PREVIEW_CAP = 5;
const AUTOMATIONS_PREVIEW_CAP = 4;

type SpaceTaskRun = SpaceWorkPage["runs"][number];

function runsByItem(runs: readonly SpaceTaskRun[]): ReadonlyMap<string, SpaceTaskRun> {
  const byItem = new Map<string, SpaceTaskRun>();
  for (const run of runs) if (!byItem.has(run.item_id)) byItem.set(run.item_id, run);
  return byItem;
}

function automationRowMeta(automation: Automation): ReactNode {
  if (automation.pending_approvals.kind === "pending") {
    return (
      <StatusMark kind="word" tone="warn">
        {`${countOf(automation.pending_approvals.count, "request")} to review`}
      </StatusMark>
    );
  }
  const state = automationState(automation);
  if (state === "asking_approval" || state === "asking_connection") {
    return (
      <StatusMark kind="word" tone="warn">
        {AUTOMATION_STATE_WORDS[state]}
      </StatusMark>
    );
  }
  if (state === "failed" || state === "blocked") {
    return (
      <StatusMark kind="word" tone="bad">
        {AUTOMATION_STATE_WORDS[state]}
      </StatusMark>
    );
  }
  if (!automation.enabled) return "Paused";
  if (automation.last_run.kind === "ran") {
    const ago = formatRelativeFromNow(automation.last_run.at);
    if (ago !== "") return `Ran ${ago}`;
  }
  if (automation.next_run.kind === "scheduled") {
    const next = formatRelativeFromNow(automation.next_run.at);
    if (next !== "") return next;
  }
  return automationScheduleLabel(automation);
}

function draftTaskInSpace(spaceKey: string, onClose: () => void): void {
  const state = useStore.getState();
  const currentId = state.currentSessionId;
  const atHome =
    state.pendingSessionId === null &&
    currentId !== null &&
    selectAtSpaceHome(state, spaceKey, conversationSessionIdOf(state.spaces.detailByKey[spaceKey]));
  onClose();
  if (atHome) {
    putInComposer(currentId, "Start a Task to ", { answer: false });
    return;
  }
  void navigateToSpace(spaceKey).then(() => {
    const settled = useStore.getState();
    if (
      settled.pendingSessionId === null &&
      settled.currentSessionId !== null &&
      selectAtSpaceHome(
        settled,
        spaceKey,
        conversationSessionIdOf(settled.spaces.detailByKey[spaceKey])
      )
    ) {
      putInComposer(settled.currentSessionId, "Start a Task to ", { answer: false });
    }
  });
}

function spaceTaskHandlers(item: SpaceTask, onClose: () => void): TaskMenuHandlers {
  return {
    change: (patch) =>
      void changeTask(item, patch).catch((cause: unknown) =>
        showNotice(
          {
            title: "Couldn’t update the Task",
            detail: reportActionFailure("update Task from Space", cause, {
              context: { id: item.item_id }
            }),
            status: { word: "failed", tone: "danger" }
          },
          `space-task:${item.item_id}`
        )
      ),
    stop: () =>
      void stopTask(item).then(() => {
        const detail = stopFailure(useTaskStore.getState().stops.get(item.item_id));
        if (detail !== null) {
          showNotice(
            {
              title: "Couldn’t stop the Task",
              detail,
              status: { word: "failed", tone: "danger" }
            },
            `space-task-stop:${item.item_id}`
          );
        }
      }),
    openSource: () => {
      const origin = item.sources.find((source) => source.kind === "chat");
      if (!origin) return;
      void navigateToTaskSource(origin)
        .then((navigation) => {
          if (navigation.ok) onClose();
          else
            showNotice(
              {
                title: "Couldn’t open the source chat",
                detail: navigation.error,
                status: { word: "failed", tone: "danger" }
              },
              `space-task-source:${item.item_id}`
            );
        })
        .catch((cause: unknown) =>
          showNotice(
            {
              title: "Couldn’t open the source chat",
              detail: reportActionFailure("open Task source from Space", cause, {
                context: { id: item.item_id }
              }),
              status: { word: "failed", tone: "danger" }
            },
            `space-task-source:${item.item_id}`
          )
        );
    }
  };
}

export function SpaceTasksSection({
  detail,
  page,
  phase,
  retry,
  mutable,
  onClose
}: {
  detail: SpaceDetail;
  page: SpaceWorkPage | null;
  phase: RemotePhase;
  retry: () => void;
  mutable: boolean;
  onClose: () => void;
}): React.JSX.Element {
  const runs = useMemo(() => runsByItem(page?.runs ?? []), [page]);
  const [showAllOpen, setShowAllOpen] = useState(false);
  const [showFinished, setShowFinished] = useState(false);
  const { openTasks, finished } = useMemo(() => {
    const items = (page?.items ?? []).toSorted(byState);
    const activeItems: SpaceTask[] = [];
    const waitingItems: SpaceTask[] = [];
    const finishedItems: SpaceTask[] = [];
    for (const item of items) {
      const group = taskListGroup(stateOf(item));
      if (group === "active") activeItems.push(item);
      else if (group === "waiting") waitingItems.push(item);
      else finishedItems.push(item);
    }
    return { openTasks: [...activeItems, ...waitingItems], finished: finishedItems };
  }, [page]);
  const visibleOpen = showAllOpen ? openTasks : openTasks.slice(0, TASKS_PREVIEW_CAP);
  const hiddenOpen = openTasks.length - visibleOpen.length;
  const hasAny = openTasks.length > 0 || finished.length > 0;
  const addButton = mutable ? (
    <Button
      size="sm"
      variant="ghost"
      textRole="add"
      leadingIcon={<Plus size={ICON.XS} aria-hidden />}
      onClick={() => draftTaskInSpace(detail.key, onClose)}
    >
      Add
    </Button>
  ) : undefined;

  if (page === null) {
    if (phase === LOAD_PHASE.error) {
      return (
        <SpaceOpenSection label="Tasks" divider action={addButton}>
          <LoadFailure kind="spaceTasks" onRetry={retry} />
        </SpaceOpenSection>
      );
    }
    const loadingRows = (
      <ListLoading label="Loading Tasks">
        <Skeleton height={28} radius={6} />
        <Skeleton height={28} radius={6} />
      </ListLoading>
    );
    if (detail.counts.tasks > 0) {
      return (
        <SpaceFocalCard label="Tasks" action={addButton}>
          {loadingRows}
        </SpaceFocalCard>
      );
    }
    return (
      <SpaceOpenSection label="Tasks" divider action={addButton}>
        {loadingRows}
      </SpaceOpenSection>
    );
  }

  if (!hasAny) {
    return (
      <SpaceOpenSection label="Tasks" divider action={addButton}>
        {phase === LOAD_PHASE.error ? (
          <LoadFailure kind="spaceTasks" onRetry={retry} />
        ) : (
          <ListRow quiet label="No Tasks in this Space" />
        )}
      </SpaceOpenSection>
    );
  }

  return (
    <SpaceFocalCard label="Tasks" count={openTasks.length} action={addButton}>
      {phase === LOAD_PHASE.error && <LoadFailure kind="spaceTasksRefresh" onRetry={retry} />}
      {visibleOpen.map((item) => (
        <SpaceTaskRow
          key={item.item_id}
          item={item}
          run={runs.get(item.item_id)}
          mutable={mutable}
          onClose={onClose}
          onOpen={() => {
            onClose();
            openTaskPeek(item.item_id, item);
          }}
        />
      ))}
      {openTasks.length > TASKS_PREVIEW_CAP && (
        <ListRow
          as="button"
          quiet
          density="compact"
          aria-expanded={showAllOpen}
          lead={
            showAllOpen ? (
              <ChevronUp size={ICON.XS} aria-hidden />
            ) : (
              <ChevronDown size={ICON.XS} aria-hidden />
            )
          }
          label={showAllOpen ? "Show fewer" : `${hiddenOpen} more`}
          onClick={() => setShowAllOpen((current) => !current)}
        />
      )}
      {finished.length > 0 && (
        <ListRow
          as="button"
          quiet
          density="compact"
          aria-expanded={showFinished}
          lead={
            showFinished ? (
              <ChevronDown size={ICON.XS} aria-hidden />
            ) : (
              <ChevronRight size={ICON.XS} aria-hidden />
            )
          }
          label={`${finished.length} finished`}
          onClick={() => setShowFinished((current) => !current)}
        />
      )}
      {showFinished &&
        finished.map((item) => (
          <SpaceTaskRow
            key={item.item_id}
            item={item}
            run={runs.get(item.item_id)}
            mutable={mutable}
            onClose={onClose}
            onOpen={() => {
              onClose();
              openTaskPeek(item.item_id, item);
            }}
          />
        ))}
    </SpaceFocalCard>
  );
}

function SpaceTaskRow({
  item,
  run,
  mutable,
  onClose,
  onOpen
}: {
  readonly item: SpaceTask;
  readonly run: SpaceTaskRun | undefined;
  readonly mutable: boolean;
  readonly onClose: () => void;
  readonly onOpen: () => void;
}) {
  const state = stateOf(item);
  const running = state === "working" || run?.run.kind === TASK_RUN.running;
  const activeChatRunId =
    state === "working" &&
    run?.run.kind === TASK_RUN.running &&
    run.run.chat_run.kind === RUN_REF.run
      ? run.run.chat_run.run_id
      : null;
  const live = useSessionLiveStatus({
    sessionId: state === "working" ? (run?.session_id ?? null) : null,
    runId: activeChatRunId,
    observeProgress: false
  });
  const menu = useRowMenu();
  const preview = usePreview(
    { kind: "task", task: { item_id: item.item_id } },
    { label: item.text, side: "inline" }
  );
  const wakeAt = item.next_attempt.kind === TASK_NEXT_ATTEMPT.at ? item.next_attempt.at : null;
  const detail = state === "working" ? (live.line ?? undefined) : undefined;
  let meta: string | false = false;
  if (state === "waiting" && wakeAt !== null) {
    const formatted = formatRelativeFromNow(wakeAt);
    if (formatted !== "") meta = formatted;
  }
  return (
    <>
      <ListRow
        as="button"
        lead={<TaskStateGlyph state={state} />}
        label={
          <>
            <span className="sr-only">{STATE_LABEL[state]}: </span>
            {item.text}
          </>
        }
        detail={detail}
        meta={meta}
        bind={preview.triggerProps}
        onClick={onOpen}
        onContextMenu={menu.triggers.onContextMenu}
        onKeyDown={menu.triggers.onKeyDown}
      />
      {preview.card}
      <ContextMenu
        state={menu.position}
        onClose={menu.close}
        ariaLabel={`${item.text} actions`}
        entries={
          menu.position
            ? taskMenuEntries({
                item,
                state,
                running,
                surface: "elsewhere",
                mutable,
                handlers: spaceTaskHandlers(item, onClose)
              })
            : []
        }
      />
    </>
  );
}

export function SpaceAutomationsSection({
  rows,
  hasTasks,
  onClose
}: {
  rows: readonly Automation[];
  hasTasks: boolean;
  onClose: () => void;
}): React.JSX.Element | null {
  const [showAll, setShowAll] = useState(false);
  if (rows.length === 0) return null;
  const visible = showAll ? rows : rows.slice(0, AUTOMATIONS_PREVIEW_CAP);
  const hidden = rows.length - visible.length;
  return (
    <SpaceOpenSection label="Automations" count={rows.length} divider={!hasTasks}>
      {visible.map((automation) => {
        const TriggerIcon = automationTriggerIcon(automation.triggers[0]);
        const running =
          automation.pending_approvals.kind !== "pending" &&
          automationState(automation) === "running";
        return (
          <ListRow
            key={automation.task_id}
            as="button"
            lead={<TriggerIcon size={ICON.XS} aria-hidden className="text-muted" />}
            label={automation.name.trim() || "Untitled"}
            meta={running ? undefined : automationRowMeta(automation)}
            end={running ? { kind: "value", node: railDot("working").mark } : undefined}
            onClick={() => {
              onClose();
              void navigateToAutomations(automation.task_id);
            }}
          />
        );
      })}
      {rows.length > AUTOMATIONS_PREVIEW_CAP && (
        <ListRow
          as="button"
          quiet
          density="compact"
          aria-expanded={showAll}
          lead={
            showAll ? (
              <ChevronUp size={ICON.XS} aria-hidden />
            ) : (
              <ChevronDown size={ICON.XS} aria-hidden />
            )
          }
          label={showAll ? "Show fewer" : `${hidden} more`}
          onClick={() => setShowAll((current) => !current)}
        />
      )}
    </SpaceOpenSection>
  );
}
