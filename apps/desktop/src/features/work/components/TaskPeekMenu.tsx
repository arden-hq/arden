import { useRef, useState } from "react";
import {
  TASK_CHANGE,
  TASK_NEXT_ATTEMPT,
  TASK_STATUS,
  type SpaceTask,
  type SpaceWorkPage,
  type TaskChange
} from "@arden-hq/protocol/spaces/work";
import type { TokenCap } from "@arden-hq/protocol/settings";
import { MoreHorizontal } from "@/components/icons";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { Button } from "@/components/ui/Button";
import { ContextMenuRows } from "@/components/ui/ContextMenuRows";
import { NestedViews } from "@/components/ui/NestedViews";
import { contextMenuViews } from "@/components/ui/contextMenuViews";
import { taskMenuEntries } from "@/actions/taskMenu";
import type { WorkState } from "@/domain/work/workState";
import { ICON } from "@/lib/theme/icons";
import { sameTokenCap, taskTokenCapChoices, taskWakeForm } from "./TaskPeekSections";
import { taskRunning } from "./taskPeekText";

export function TaskPeekMenu({
  item,
  state,
  run,
  locked,
  stopLocked,
  update,
  stop,
  openSource,
  moveToChat,
  addFile,
  invalidWake
}: {
  item: SpaceTask;
  state: WorkState;
  run: SpaceWorkPage["runs"][number] | undefined;
  locked: boolean;
  stopLocked: boolean;
  update: (changes: ReadonlyArray<TaskChange>) => Promise<void>;
  stop: () => Promise<void>;
  openSource: () => void;
  moveToChat: () => void;
  addFile: () => void;
  invalidWake: () => void;
}): React.JSX.Element {
  const [wakeDate, setWakeDate] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuDepth, setMenuDepth] = useState(0);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const wakeAt = item.next_attempt.kind === TASK_NEXT_ATTEMPT.at ? item.next_attempt.at : null;
  const wakeTitle = wakeAt === null ? "Set wake date" : "Change wake date";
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
  const wakeForm = taskWakeForm({
    wakeDate,
    setWakeDate,
    hasDate: wakeAt !== null,
    locked,
    invalid: invalidWake,
    save: (timestamp) => {
      void update([
        {
          kind: TASK_CHANGE.next_attempt,
          next_attempt: { kind: TASK_NEXT_ATTEMPT.at, at: new Date(timestamp).toISOString() }
        },
        ...(item.status === TASK_STATUS.deferred
          ? []
          : [{ kind: TASK_CHANGE.status, status: TASK_STATUS.deferred } as const])
      ]);
      setMenuOpen(false);
    },
    remove: () => {
      void update([
        { kind: TASK_CHANGE.next_attempt, next_attempt: { kind: TASK_NEXT_ATTEMPT.none } }
      ]);
      setMenuOpen(false);
    }
  });
  const setCap = (next: TokenCap) => {
    setMenuOpen(false);
    if (!sameTokenCap(next, item.token_budget))
      void update([{ kind: TASK_CHANGE.token_budget, token_budget: next }]);
  };
  return (
    <>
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
            { id: "wake", title: wakeTitle, kind: "menu-form", render: () => wakeForm },
            {
              id: "token-cap",
              title: "Token cap",
              kind: "menu-form",
              render: (openView) => (
                <ContextMenuRows
                  entries={taskTokenCapChoices({ cap: item.token_budget, locked, setCap })}
                  onClose={() => setMenuOpen(false)}
                  openView={openView}
                />
              )
            },
            ...contextMenuViews(menuEntries, { onClose: () => setMenuOpen(false) })
          ]}
        >
          {(openView) => (
            <div className="task-menu__rows">
              <ContextMenuRows
                entries={menuEntries}
                onClose={() => setMenuOpen(false)}
                openView={openView}
              />
            </div>
          )}
        </NestedViews>
      </AnchoredPopover>
    </>
  );
}
