import { TASK_NEXT_ATTEMPT, TASK_SPACE } from "@arden-hq/protocol/spaces/work";
import { SPACE_TASK_STATUS } from "@/lib/protocolValues/spaces";
import { memo, useState } from "react";
import { SpaceName } from "@/components/domain/space-mark/SpaceName";
import "@/components/ui/work-rows.css";
import { setDragPayload } from "@/lib/dom/drag";
import { WorkListRow, type WorkMainTrigger } from "@/components/layout/WorkList";
import { entityHref } from "@/lib/navigation/entityReferences";
import type { SpaceTask } from "@/api/spaces";
import { formatRelativePast, formatRelativeUntil } from "@/lib/format/format";
import { STATE_LABEL, stateOf, type WorkState, WORK_STATE } from "@/domain/work/workState";

const LIVE_STATES = new Set<WorkState>(["needs_you", "stopped", "working", "waiting", "on_hold"]);

const completedAt = (item: SpaceTask): string | undefined =>
  item.status === SPACE_TASK_STATUS.done || item.status === SPACE_TASK_STATUS.cancelled
    ? item.completed_at
    : undefined;

function whenOf(item: SpaceTask, state: WorkState): string {
  if (state === WORK_STATE.done) return formatRelativePast(completedAt(item) ?? item.updated_at);
  if (state === WORK_STATE.deferred && item.next_attempt.kind === TASK_NEXT_ATTEMPT.at)
    return `wakes ${formatRelativeUntil(item.next_attempt.at)}`;
  return formatRelativePast(item.updated_at);
}

export interface WorkRowProps {
  item: SpaceTask;
  spaceTitle: string;
  showSpace: boolean;
  onOpen: (item: SpaceTask) => void;
  mainTrigger: WorkMainTrigger;
}

export const WorkRow = memo(function WorkRow({
  item,
  spaceTitle,
  showSpace,
  onOpen,
  mainTrigger
}: WorkRowProps) {
  const spaceName =
    item.space.kind === TASK_SPACE.space ? (
      <SpaceName spaceKey={item.space.space_id}>{spaceTitle}</SpaceName>
    ) : (
      spaceTitle
    );
  const state = stateOf(item);
  const [dragging, setDragging] = useState(false);

  return (
    <WorkListRow
      id={item.item_id}
      live={LIVE_STATES.has(state)}
      quiet={state === WORK_STATE.done || state === WORK_STATE.deferred}
      dragging={dragging}
      drag={{
        draggable: true,
        onDragStart: (event) => {
          setDragPayload(
            event.dataTransfer,
            [{ kind: "ref", label: item.text, href: entityHref("task", item.item_id) }],
            item.text
          );
          setDragging(true);
        },
        onDragEnd: () => setDragging(false)
      }}
      main={{
        kind: "action",
        trigger: {
          ...mainTrigger,
          "aria-label": `Open task: ${item.text}`,
          onClick: () => onOpen(item)
        }
      }}
      label={item.text}
      detail={showSpace ? spaceName : undefined}
      time={
        <>
          <i className="sr-only">Updated </i>
          {whenOf(item, state)}
        </>
      }
      state={
        <span className="work-table__state" data-s={state}>
          {STATE_LABEL[state]}
        </span>
      }
    />
  );
});
