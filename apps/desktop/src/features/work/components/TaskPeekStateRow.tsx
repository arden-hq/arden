import {
  TASK_BLOCK,
  TASK_CHANGE,
  TASK_HOLD,
  TASK_NEXT_ATTEMPT,
  TASK_RUN,
  TASK_STATUS,
  type SpaceTask,
  type SpaceWorkPage,
  type TaskChange
} from "@arden-hq/protocol/spaces/work";
import type { TaskStopState } from "@/stores/tasks";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { formatRelativePast } from "@/lib/format/format";
import {
  STATE_LABEL,
  WAIT_TITLE,
  WORK_STATE,
  stateTone,
  waitOf,
  type WorkState
} from "@/domain/work/workState";
import { stopKindOf, stopLabel, taskRunning } from "./taskPeekText";
import { SPACE_TASK_OWNER } from "@/lib/protocolValues/spaces";
import { TaskStateBar, TaskStateMark } from "@/components/layout/TaskStateBar";
import { TaskPeekMenu } from "./TaskPeekMenu";

export function TaskPeekStateRow({
  item,
  state,
  asking,
  run,
  locked,
  questionsReady,
  stopState,
  stopInFlight,
  stopLocked,
  update,
  stop,
  openSource,
  moveToChat,
  addFile,
  invalidWake,
  live,
  rule
}: {
  item: SpaceTask;
  state: WorkState;
  asking: boolean;
  run: SpaceWorkPage["runs"][number] | undefined;
  locked: boolean;
  questionsReady: boolean;
  stopState: TaskStopState | undefined;
  stopInFlight: boolean;
  stopLocked: boolean;
  update: (changes: ReadonlyArray<TaskChange>) => Promise<void>;
  stop: () => Promise<void>;
  openSource: () => void;
  moveToChat: () => void;
  addFile: () => void;
  invalidWake: () => void;
  live: ReactNode;
  rule: boolean;
}): React.JSX.Element {
  const wait = state === WORK_STATE.needsYou ? "you" : waitOf(item);
  const stopKind = stopKindOf(item);
  const retryScheduled = item.next_attempt.kind === TASK_NEXT_ATTEMPT.at;
  const finishedAt =
    item.status === TASK_STATUS.done || item.status === TASK_STATUS.cancelled
      ? item.completed_at
      : item.updated_at;
  const lastAt = run?.run.kind === TASK_RUN.running ? run.run.started_at : finishedAt;
  return (
    <TaskStateBar
      state={state}
      stop={stopKind ?? undefined}
      live={live}
      rule={rule}
      badge={
        wait ? (
          <Badge tone="warn" size="lg" icon={<TaskStateMark />}>
            {state === WORK_STATE.needsYou ? STATE_LABEL.needs_you : WAIT_TITLE[wait]}
            <small>{formatRelativePast(item.updated_at)}</small>
          </Badge>
        ) : (
          <Badge
            tone={stateTone(state, stopKind)}
            size="lg"
            variant="ghost"
            icon={<TaskStateMark state={state} />}
          >
            {STATE_LABEL[state]}
            <small>{formatRelativePast(lastAt)}</small>
          </Badge>
        )
      }
    >
      {state === WORK_STATE.onHold && item.hold.kind === TASK_HOLD.held && !asking && (
        <Button
          size="sm"
          variant="ghost"
          disabled={locked || !questionsReady}
          onClick={() =>
            void update([{ kind: TASK_CHANGE.block, block: { kind: TASK_BLOCK.unblocked } }])
          }
        >
          Resume Task
        </Button>
      )}
      {state === WORK_STATE.stopped && item.owner === SPACE_TASK_OWNER.worker && !asking && (
        <Button
          size="sm"
          variant="ghost"
          disabled={locked || retryScheduled}
          onClick={() =>
            void update([
              {
                kind: TASK_CHANGE.next_attempt,
                next_attempt: { kind: TASK_NEXT_ATTEMPT.at, at: new Date().toISOString() }
              }
            ])
          }
        >
          {retryScheduled ? "Retry scheduled" : "Retry"}
        </Button>
      )}
      {taskRunning(run) && (
        <Button
          size="sm"
          variant="ghost"
          className="task-peek__stop"
          data-stop-phase={stopState?.phase}
          disabled={stopLocked}
          aria-live="polite"
          aria-busy={stopInFlight ? true : undefined}
          onClick={() => void stop()}
        >
          {stopLabel(stopInFlight, stopState)}
        </Button>
      )}
      <TaskPeekMenu
        item={item}
        state={state}
        run={run}
        locked={locked}
        stopLocked={stopLocked}
        update={update}
        stop={stop}
        openSource={openSource}
        moveToChat={moveToChat}
        addFile={addFile}
        invalidWake={invalidWake}
      />
    </TaskStateBar>
  );
}
