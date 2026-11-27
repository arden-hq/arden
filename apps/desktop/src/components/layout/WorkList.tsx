import type { DragEvent, HTMLAttributes, ReactElement, ReactNode, Ref } from "react";
import { DragDropVertical } from "@/components/icons";
import { BareButton } from "@/components/ui/Button";
import { CORNER } from "@/components/layout/corners";
import { LIST_ROW } from "@/components/ui/ListRow";
import { EdgeScroll } from "@/components/ui/EdgeScroll";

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

type WorkMain = { kind: "action"; trigger: WorkMainTrigger } | { kind: "static" };

export function WorkList({
  children,
  ref
}: {
  children: ReactNode;
  ref?: Ref<HTMLDivElement>;
}): ReactElement {
  return (
    <EdgeScroll
      className="grid gap-0 max-h-76 overflow-y-auto overscroll-y-contain [--scroll-edge-start:28px] [--scroll-edge-end:28px]"
      role="rowgroup"
      ref={ref}
      data-scroll=""
    >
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
      <b className="block min-w-0 py-[calc((var(--control-size-sm)-1lh)/2)] [font:var(--type-control)] text-ink-soft truncate group-data-[live]/row:text-ink group-data-[quiet]/row:text-muted">
        {label}
      </b>
      <i className="block min-w-0 max-w-full py-[calc((var(--control-size-sm)-1lh)/2)] [font:var(--type-meta)] not-italic text-muted truncate group-data-[quiet]/row:text-whisper">
        {detail}
      </i>
      <u className="block justify-self-end py-[calc((var(--control-size-sm)-1lh)/2)] [font:var(--type-meta-strong)] tabular-nums text-muted no-underline whitespace-nowrap group-data-[quiet]/row:text-whisper">
        {time}
      </u>
    </>
  );
  return (
    <div
      role="row"
      className={`${LIST_ROW} work-table__row group/row grid! grid-cols-[minmax(0,1fr)_9.5rem_2.75rem_4.25rem] gap-3! items-start! min-h-0! py-1! px-2.5! text-inherit! [font-size:inherit]! [line-height:inherit]! data-[dragging]:opacity-40`}
      data-reveal-scope=""
      data-interactive=""
      data-grid-row=""
      data-id={id}
      data-live={live ? "" : undefined}
      data-quiet={quiet ? "" : undefined}
      data-dragging={dragging ? "" : undefined}
      {...drag}
    >
      <div role="gridcell" className="col-[1/-2] grid grid-cols-subgrid items-center min-w-0">
        {main.kind === "action" ? (
          <button
            type="button"
            className="col-span-full grid grid-cols-subgrid items-start min-w-0 gap-3 h-auto px-0 text-left [[draggable=true]_&]:cursor-grab"
            data-grid-cell=""
            {...main.trigger}
          >
            {content}
          </button>
        ) : (
          <span className="col-span-full grid grid-cols-subgrid items-start min-w-0 gap-3 h-auto px-0 text-left [[draggable=true]_&]:cursor-grab">
            {content}
          </span>
        )}
      </div>
      <div role="gridcell" className="col-[-2/-1] flex items-center min-w-0">
        {state}
      </div>
      {children}
    </div>
  );
}

const INLINE_ROWS_CLASS =
  "relative flex flex-col p-1 rounded-[var(--surface-radius)] [--surface-radius:var(--r-menu)] [--surface-inset:var(--space-1)] [.md.typeset_&:not(.au-block_*)]:mt-[var(--space-1-5)] [.md.typeset_&:not(.au-block_*)]:mb-[var(--typeset-block-flow)] shadow-[inset_0_0_0_var(--border-width)_var(--edge)]";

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
    <div className={INLINE_ROWS_CLASS} {...CORNER.menu} data-reveal-scope>
      <BareButton
        className="absolute top-1 end-full me-1 grid place-items-center size-[var(--control-size-sm)] border-0 rounded-control bg-none text-muted cursor-grab transition-colors duration-[var(--motion-snap)] ease-[var(--smooth-out)] active:cursor-grabbing hover:text-ink [&_svg]:size-[var(--icon-size)] [[data-reduce-motion=true]_&]:transition-none"
        data-reveal
        aria-label={dragLabel}
        draggable
        onDragStart={onDragStart}
      >
        <DragDropVertical aria-hidden />
      </BareButton>
      {children}
    </div>
  );
}

export function WorkListPlaceholder({ rows }: { rows: number }): ReactElement {
  return (
    <div className={INLINE_ROWS_CLASS} {...CORNER.menu} aria-hidden>
      {Array.from({ length: rows }, (_, index) => (
        <WorkListSkeletonRow key={index} />
      ))}
    </div>
  );
}

export function WorkListSkeletonRow(): ReactElement {
  return (
    <div
      className="min-h-[var(--control-size-sm)] my-1 bg-[var(--state-hover-bg)]"
      {...CORNER.fill}
      aria-hidden
    />
  );
}
