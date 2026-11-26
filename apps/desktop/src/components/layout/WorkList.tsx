import type { HTMLAttributes, ReactElement, ReactNode, Ref } from "react";
import { LIST_ROW } from "@/components/ui/ListRow";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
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
