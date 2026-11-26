import type { DragEvent, HTMLAttributes, ReactElement, ReactNode, Ref } from "react";
import { DragDropVertical } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { CORNER } from "@/components/layout/corners";
import { LIST_ROW } from "@/components/ui/ListRow";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import "./authored-rows.css";
import "./work-list.css";

export type WorkMainTrigger = Pick<
  HTMLAttributes<HTMLButtonElement>,
  | "onClick"
  | "onContextMenu"
  | "onKeyDown"
  | "onMouseEnter"
  | "onMouseLeave"
  | "onFocus"
  | "onBlur"
  | "onPointerDown"
  | "onClickCapture"
  | "aria-label"
  | "aria-describedby"
> & { ref?: Ref<HTMLButtonElement>; "data-preview"?: string | undefined };

const WORK_MAIN_KIND = { action: "action", static: "static" } as const;

type WorkMain =
  | { kind: typeof WORK_MAIN_KIND.action; trigger: WorkMainTrigger }
  | { kind: typeof WORK_MAIN_KIND.static };

export function WorkList({
  children,
  ref
}: {
  children: ReactNode;
  ref?: Ref<HTMLDivElement>;
}): ReactElement {
  return (
    <EdgeScroll className="work-list" role="rowgroup" ref={ref} data-scroll="">
      {children}
    </EdgeScroll>
  );
}

export function WorkListRow({
  main,
  label,
  detail,
  time,
  state,
  live,
  quiet,
  dragging,
  id,
  drag,
  children
}: {
  main: WorkMain;
  label: ReactNode;
  detail: ReactNode;
  time: ReactNode;
  state: ReactNode;
  live?: boolean;
  quiet?: boolean;
  dragging?: boolean;
  id?: string;
  drag?: Pick<HTMLAttributes<HTMLDivElement>, "draggable" | "onDragStart" | "onDragEnd">;
  children?: ReactNode;
}): ReactElement {
  const content = (
    <>
      <b>{label}</b>
      <i>{detail}</i>
      <u>{time}</u>
    </>
  );
  return (
    <div
      role="row"
      className={`${LIST_ROW} work-table__row`}
      data-reveal-scope=""
      data-interactive=""
      data-grid-row=""
      data-id={id}
      data-live={live ? "" : undefined}
      data-quiet={quiet ? "" : undefined}
      data-dragging={dragging ? "" : undefined}
      {...drag}
    >
      <div role="gridcell" className="work-table__cell-main">
        {main.kind === WORK_MAIN_KIND.action ? (
          <button type="button" className="work-table__main" data-grid-cell="" {...main.trigger}>
            {content}
          </button>
        ) : (
          <span className="work-table__main">{content}</span>
        )}
      </div>
      <div role="gridcell" className="work-table__cell-state">
        {state}
      </div>
      {children}
    </div>
  );
}

export function WorkListFrame({
  dragLabel,
  onDragStart,
  children
}: {
  dragLabel: string;
  onDragStart: (event: DragEvent) => void;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="inline-rows" {...CORNER.menu} data-reveal-scope>
      <Button
        variant="bare"
        className="inline-rows__grip"
        data-reveal
        aria-label={dragLabel}
        draggable
        onDragStart={onDragStart}
      >
        <DragDropVertical aria-hidden />
      </Button>
      {children}
    </div>
  );
}

export function WorkListPlaceholder({ rows }: { rows: number }): ReactElement {
  return (
    <div className="inline-rows" {...CORNER.menu} aria-hidden>
      {Array.from({ length: rows }, (_, index) => (
        <WorkListSkeletonRow key={index} />
      ))}
    </div>
  );
}

export function WorkListSkeletonRow(): ReactElement {
  return <div className="inline-rows__skeleton" {...CORNER.fill} aria-hidden />;
}
