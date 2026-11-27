import { useRef, useState, type ReactNode } from "react";
import type { TokenCap } from "@arden-hq/protocol/settings";
import {
  TASK_BLOCK,
  TASK_CHANGE,
  TASK_HOLD,
  TASK_NEXT_ATTEMPT,
  TASK_RUN,
  TASK_STATUS,
  type SpaceTask,
  type TaskChange
} from "@arden-hq/protocol/spaces/work";
import { taskMenuEntries } from "@/actions/taskMenu";
import { MoreHorizontal } from "@/components/icons";
import { TaskStateBar, TaskStateMark } from "@/components/layout/TaskStateBar";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ContextMenuRows } from "@/components/ui/ContextMenuRows";
import { contextMenuViews } from "@/components/ui/contextMenuViews";
import { Input } from "@/components/ui/Input";
import { NestedViews } from "@/components/ui/NestedViews";
import {
  STATE_LABEL,
  stateTone,
  WAIT_TITLE,
  waitOf,
  type WorkState
} from "@/domain/work/workState";
import { formatRelativePast } from "@/lib/format/format";
import { ICON } from "@/lib/theme/icons";
import type { TaskStopState } from "@/stores/tasks";
import {
  sameTokenCap,
  stopKindOf,
  stopLabel,
  taskRunning,
  taskTokenCapChoices,
  type TaskRun
} from "../lib/taskPeek";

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
  run: TaskRun | undefined;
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
}): ReactNode {
  const [wakeDate, setWakeDate] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuDepth, setMenuDepth] = useState(0);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const wait = state === "needs_you" ? "you" : waitOf(item);
  const stopKind = stopKindOf(item);
  const wakeAt = item.next_attempt.kind === TASK_NEXT_ATTEMPT.at ? item.next_attempt.at : null;
  const wakeTitle = wakeAt === null ? "Set wake date" : "Change wake date";
  const finishedAt =
    item.status === TASK_STATUS.done || item.status === TASK_STATUS.cancelled
      ? item.completed_at
      : item.updated_at;
  const lastAt = run?.run.kind === TASK_RUN.running ? run.run.started_at : finishedAt;
  const menuEntries = taskMenuEntries({
    item,
    state,
    running: taskRunning(run) && !stopLocked,
    surface: "peek",
    mutable: !locked,
    handlers: {
      change: (changes) => void update(changes),
      stop: () => void stop(),
      openSource
    },
    local: [
      { id: "move", label: "Move to chat…", disabled: locked, run: moveToChat },
      { id: "add-file", label: "Add file", disabled: locked, run: addFile },
      {
        id: "wake",
        label: wakeTitle,
        disabled: locked,
        keepOpen: true,
        run: () => {
          const date = wakeAt === null ? null : new Date(wakeAt);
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
        disabled: locked,
        keepOpen: true,
        run: () => undefined
      }
    ]
  });
  const setCap = (next: TokenCap) => {
    setMenuOpen(false);
    if (!sameTokenCap(next, item.token_budget))
      void update([{ kind: TASK_CHANGE.token_budget, token_budget: next }]);
  };
  return (
    <TaskStateBar
      state={state}
      stop={stopKind ?? undefined}
      live={live}
      rule={rule}
      badge={
        wait ? (
          <Badge tone="warn" size="lg" icon={<TaskStateMark />}>
            {state === "needs_you" ? STATE_LABEL.needs_you : WAIT_TITLE[wait]}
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
      {state === "on_hold" && item.hold.kind === TASK_HOLD.held && !asking && (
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
      {state === "stopped" && item.owner === "worker" && !asking && (
        <Button
          size="sm"
          variant="ghost"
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
        holdsForm={menuDepth > 0}
      >
        <NestedViews
          onDepthChange={setMenuDepth}
          views={[
            {
              id: "wake",
              title: wakeTitle,
              kind: "menu-form",
              render: () => (
                <form
                  className="flex flex-wrap gap-2 [&_label]:w-full"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const timestamp = new Date(wakeDate).getTime();
                    if (Number.isFinite(timestamp) && timestamp > Date.now()) {
                      void update([
                        {
                          kind: TASK_CHANGE.next_attempt,
                          next_attempt: {
                            kind: TASK_NEXT_ATTEMPT.at,
                            at: new Date(timestamp).toISOString()
                          }
                        },
                        ...(item.status === TASK_STATUS.deferred
                          ? []
                          : [{ kind: TASK_CHANGE.status, status: TASK_STATUS.deferred } as const])
                      ]);
                      setMenuOpen(false);
                    } else invalidWake();
                  }}
                >
                  <label>
                    <span className="sr-only">Wake date</span>
                    <Input
                      type="datetime-local"
                      value={wakeDate}
                      required
                      disabled={locked}
                      onChange={(event) => setWakeDate(event.target.value)}
                    />
                  </label>
                  <Button type="submit" size="sm" variant="secondary" disabled={locked}>
                    Save date
                  </Button>
                  {wakeAt !== null && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={locked}
                      onClick={() => {
                        void update([
                          {
                            kind: TASK_CHANGE.next_attempt,
                            next_attempt: { kind: TASK_NEXT_ATTEMPT.none }
                          }
                        ]);
                        setMenuOpen(false);
                      }}
                    >
                      Remove date
                    </Button>
                  )}
                </form>
              )
            },
            {
              id: "token-cap",
              title: "Token cap",
              kind: "menu-form",
              render: (openView) => (
                <ContextMenuRows
                  entries={taskTokenCapChoices(item.token_budget, locked, setCap)}
                  onClose={() => setMenuOpen(false)}
                  openView={openView}
                />
              )
            },
            ...contextMenuViews(menuEntries, { onClose: () => setMenuOpen(false) })
          ]}
        >
          {(openView) => (
            <div className="w-47">
              <ContextMenuRows
                entries={menuEntries}
                onClose={() => setMenuOpen(false)}
                openView={openView}
              />
            </div>
          )}
        </NestedViews>
      </AnchoredPopover>
    </TaskStateBar>
  );
}
