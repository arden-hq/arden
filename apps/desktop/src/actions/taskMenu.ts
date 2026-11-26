import type { MenuAction, MenuEntry } from "@/lib/menu/model";
import type { SpaceTask, UpdateSpaceTaskPatch } from "@/api/spaces";
import { isTaskUnfinished } from "@arden-hq/protocol/spaces/work";
import { openTaskPeek } from "@/stores/tasks";
import { copyLinkEntry } from "@/lib/menu/menuEntries";
import { STATE_LABEL, STATE_PATCH, type WorkState, WORK_STATE } from "@/domain/work/workState";
import {
  SPACE_TASK_OWNER,
  SPACE_TASK_RUNS_IN,
  SPACE_TASK_SOURCE_KIND
} from "@/lib/protocolValues/spaces";

const TASK_MENU_SURFACE = { peek: "peek", elsewhere: "elsewhere" } as const;
export type TaskMenuSurface = (typeof TASK_MENU_SURFACE)[keyof typeof TASK_MENU_SURFACE];

export interface TaskMenuHandlers {
  readonly change: (patch: UpdateSpaceTaskPatch) => void;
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
  const origin = item.sources.find((source) => source.kind === SPACE_TASK_SOURCE_KIND.chat);
  const cancellable = isTaskUnfinished(item.status);
  const opens: MenuAction[] = [
    ...(surface !== TASK_MENU_SURFACE.peek
      ? [{ id: "open", label: "Open task", run: () => openTaskPeek(item.item_id, item) }]
      : []),
    ...(origin ? [{ id: "source", label: "Show source chat", run: handlers.openSource }] : [])
  ];
  const run: MenuAction[] = [
    ...(running ? [{ id: "stop", label: "Stop", run: handlers.stop }] : []),
    ...(state === WORK_STATE.onHold && item.hold !== null
      ? [
          {
            id: "resume",
            label: "Resume",
            disabled: !mutable,
            run: () => handlers.change({ blocked: false })
          }
        ]
      : []),
    ...(state === WORK_STATE.stopped && item.owner === SPACE_TASK_OWNER.worker
      ? [
          {
            id: "retry",
            label: item.next_attempt_at ? "Retry scheduled" : "Retry",
            disabled: !mutable || item.next_attempt_at !== null,
            run: () => handlers.change({ next_attempt_at: new Date().toISOString() })
          }
        ]
      : []),
    ...(item.home_session_id !== null &&
    item.owner === SPACE_TASK_OWNER.worker &&
    isTaskUnfinished(item.status)
      ? [
          item.runs_in === SPACE_TASK_RUNS_IN.chat
            ? {
                id: "background",
                label: "Move to background",
                disabled: !mutable,
                run: () => handlers.change({ runs_in: "background" })
              }
            : {
                id: "work-here",
                label: "Work in its chat",
                disabled: !mutable,
                run: () => handlers.change({ runs_in: "chat" })
              }
        ]
      : [])
  ];
  return [
    ...opens,
    { id: "divider:copy", type: "separator" },
    copyLinkEntry({ kind: "task", item_id: item.item_id }),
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
            label: "Cancel task",
            tone: "danger" as const,
            disabled: !mutable,
            run: () => handlers.change({ status: "cancelled" })
          }
        ]
      : [])
  ];
}
