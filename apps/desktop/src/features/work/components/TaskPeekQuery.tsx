import { TaskPeekContent } from "@/features/work/components/TaskPeek";
import { useState } from "react";
import { SurfaceHead } from "@/components/layout/Layout";
import { TaskState } from "@/components/layout/TaskState";
import { InlineError } from "@/components/ui/InlineError";
import { Skeleton } from "@/components/ui/Skeleton";
import { Spinner } from "@/components/ui/Spinner";
import { PeekSurface } from "@/components/workspace/PeekSurface";
import { WorkspaceResizeHandle } from "@/components/workspace/WorkspaceResizeHandle";
import { useRetainedPeek } from "@/components/workspace/useRetainedPeek";
import { localWidth } from "@/hooks/useDragWidth";
import { useStore } from "@/stores";
import { closeTaskPeek, useTaskPage, useTaskStore } from "@/stores/tasks";
import { taskViewTruth, TASK_VIEW_TRUTH_KIND } from "@/domain/task/taskTruth";
import { taskHomeName } from "@/features/work/components/taskPeekText";
import { TICKET_REST, TICKET_MAX } from "@/features/work/components/taskPeekValues";

export function TaskPeek(): React.JSX.Element | null {
  const itemId = useTaskStore((state) => state.peekId);
  const { shown, onExited } = useRetainedPeek(itemId);
  return shown ? (
    <TaskPeekQuery key={shown} itemId={shown} open={itemId !== null} onExited={onExited} />
  ) : null;
}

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
        {truth.kind === TASK_VIEW_TRUTH_KIND.refreshing && <Spinner label="Refreshing Task" />}
        {(truth.kind === TASK_VIEW_TRUTH_KIND.failed ||
          truth.kind === TASK_VIEW_TRUTH_KIND.stale) && (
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
        {!(item && page) && truth.kind === TASK_VIEW_TRUTH_KIND.loading && (
          <Skeleton height="6rem" />
        )}
        {!(item && page) && truth.kind === TASK_VIEW_TRUTH_KIND.unavailable && (
          <TaskState>
            <InlineError tone="muted">{truth.message}</InlineError>
          </TaskState>
        )}
      </PeekSurface>
    </div>
  );
}
