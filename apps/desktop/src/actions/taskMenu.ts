import { TASK_HOLD } from "@arden-hq/protocol/spaces/work";
import type { MenuAction, MenuEntry } from "@/lib/menu/model";
import type { SpaceTask } from "@/api/spaces";
import {
  HOME_CHAT,
  isTaskUnfinished,
  TASK_BLOCK,
  TASK_CHANGE,
  TASK_NEXT_ATTEMPT,
  type TaskChange
} from "@arden-hq/protocol/spaces/work";
import { openTaskPeek } from "@/stores/tasks";
import { copyLinkEntry } from "@/lib/menu/menuEntries";
import { STATE_LABEL, STATE_PATCH, type WorkState } from "@/domain/work/workState";

export type TaskMenuSurface = "peek" | "elsewhere";

export interface TaskMenuHandlers {
  readonly change: (changes: ReadonlyArray<TaskChange>) => void;
  readonly stop: () => void;
  readonly openSource: () => void;
}

const STATUS_CHOICES = ["open", "deferred", "done"] as const;

export function taskMenuEntries({
  item,
  state,
  running,
  surface,
  mutable,
  handlers,
  local = []
}: {
  item: SpaceTask;
  state: WorkState;
  running: boolean;
  surface: TaskMenuSurface;
  mutable: boolean;
  handlers: TaskMenuHandlers;
  local?: readonly MenuAction[];
}): MenuEntry[] {
  const scheduled = item.next_attempt.kind === TASK_NEXT_ATTEMPT.at;
  const origin = item.sources.find((source) => source.kind === "chat");
  const cancellable = isTaskUnfinished(item.status);
  const opens: MenuAction[] = [
    ...(surface !== "peek"
      ? [{ id: "open", label: "Open Task", run: () => openTaskPeek(item.item_id, item) }]
      : []),
    ...(origin ? [{ id: "source", label: "Open source message", run: handlers.openSource }] : [])
  ];
  const run: MenuAction[] = [
    ...(running ? [{ id: "stop", label: "Stop", run: handlers.stop }] : []),
    ...(state === "on_hold" && item.hold.kind === TASK_HOLD.held
      ? [
          {
            id: "resume",
            label: "Resume",
            disabled: !mutable,
            run: () =>
              handlers.change([{ kind: TASK_CHANGE.block, block: { kind: TASK_BLOCK.unblocked } }])
          }
        ]
      : []),
    ...(state === "stopped" && item.owner === "worker"
      ? [
          {
            id: "retry",
            label: scheduled ? "Retry scheduled" : "Retry",
            disabled: !mutable || scheduled,
            run: () =>
              handlers.change([
                {
                  kind: TASK_CHANGE.next_attempt,
                  next_attempt: { kind: TASK_NEXT_ATTEMPT.at, at: new Date().toISOString() }
                }
              ])
          }
        ]
      : []),
    ...(item.home_chat.kind === HOME_CHAT.chat &&
    item.owner === "worker" &&
    isTaskUnfinished(item.status)
      ? [
          item.runs_in === "chat"
            ? {
                id: "background",
                label: "Move to background",
                disabled: !mutable,
                run: () => handlers.change([{ kind: TASK_CHANGE.runs_in, runs_in: "background" }])
              }
            : {
                id: "work-here",
                label: "Work in its chat",
                disabled: !mutable,
                run: () => handlers.change([{ kind: TASK_CHANGE.runs_in, runs_in: "chat" }])
              }
        ]
      : [])
  ];
  return [
    ...opens,
    { id: "divider:copy", type: "separator" },
    copyLinkEntry({ kind: "task", task_ref: item.task_ref }),
    { id: "divider:change", type: "separator" },
    ...run,
    {
      id: "status",
      label: "Status",
      children: STATUS_CHOICES.map((status) => ({
        id: `status:${status}`,
        label: STATE_LABEL[status],
        disabled: !mutable || item.status === status,
        run: () => handlers.change(STATE_PATCH[status])
      }))
    },
    ...local,
    ...(cancellable
      ? [
          { id: "divider:danger", type: "separator" as const },
          {
            id: "cancel",
            label: "Cancel Task",
            tone: "danger" as const,
            disabled: !mutable,
            run: () => handlers.change([{ kind: TASK_CHANGE.status, status: "cancelled" }])
          }
        ]
      : [])
  ];
}
