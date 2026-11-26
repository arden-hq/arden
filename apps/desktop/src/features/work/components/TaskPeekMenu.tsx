import { useRef, useState } from "react";
import type {
  SpaceTask,
  SpaceWorkPage,
  UpdateSpaceTaskPatch
} from "@arden-hq/protocol/spaces/work";
import { MoreHorizontal } from "@/components/icons";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { Button } from "@/components/ui/Button";
import { ContextMenuRows } from "@/components/ui/ContextMenuRows";
import { NestedViews } from "@/components/ui/NestedViews";
import { contextMenuViews } from "@/components/ui/contextMenuViews";
import { taskMenuEntries } from "@/actions/taskMenu";
import type { WorkState } from "@/domain/work/workState";
import { SPACE_TASK_STATUS } from "@/lib/protocolValues/spaces";
import { ICON } from "@/lib/theme/icons";
import { taskTokenCapChoices, taskWakeForm } from "./TaskPeekSections";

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
  update: (patch: UpdateSpaceTaskPatch) => Promise<void>;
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
  const wakeTitle = item.next_attempt_at ? "Change wake date" : "Set wake date";
  const menuEntries = taskMenuEntries({
    item,
    state,
    running: Boolean(run?.running) && !stopLocked,
    surface: "peek",
    mutable: !locked,
    handlers: {
      change: (patch) => void update(patch),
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
        disabled: locked,
        keepOpen: true,
        run: () => undefined
      }
    ]
  });
  const wakeForm = taskWakeForm({
    wakeDate,
    setWakeDate,
    hasDate: item.next_attempt_at !== null,
    locked,
    invalid: invalidWake,
    save: (timestamp) => {
      void update({
        next_attempt_at: new Date(timestamp).toISOString(),
        ...(item.status === SPACE_TASK_STATUS.deferred
          ? {}
          : { status: SPACE_TASK_STATUS.deferred })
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
