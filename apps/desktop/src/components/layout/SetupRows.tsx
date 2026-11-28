import type { FocusEventHandler, ReactElement, ReactNode } from "react";
import { ChevronDown, type ArdenIcon } from "@/components/icons";
import { Badge } from "@/components/ui/Badge";
import { LIST_ROW, ListRow, type ListRowProps } from "@/components/ui/ListRow";
import { EndSlot } from "@/components/ui/EndSlot";
import { endMarks, type EndKind } from "@/components/ui/lineEnd";
import { ICON } from "@/lib/theme/icons";
import { CORNER } from "./corners";

type SetupRole = "group" | "child" | "trigger" | "add";

type SetupRowAttributesResult = {
  "data-end"?: EndKind;
  "data-end-over"?: "";
  className: string;
  "data-static": string | undefined;
};

const BASE_SETUP_ROW = String.raw`group/setup-row [--row-height:calc(var(--control-size-lg)+var(--space-2))] [--row-pad-inline:var(--space-2)] [--row-column-gap:var(--row-column-gap-sm)] text-inherit text-[length:inherit] leading-[inherit] grid grid-cols-[auto_minmax(0,1fr)] cursor-default disabled:cursor-default data-[static]:cursor-default data-[end="value"]:grid-cols-[minmax(0,1fr)_auto] data-[end="value"]:[&>.list-row\_\_end]:[--row-end-start:0px] not-data-[end="value"]:[--line-end-min:0px] [&>.list-row\_\_end]:[--row-end-start:0px] [&>.list-row\_\_end]:justify-self-end motion-reduce:transition-none`;

const CHILD_SETUP_ROW =
  "automation-setup-row--child group/setup-child [--row-height:calc(var(--control-size-lg)+var(--space-1))] disabled:[--reveal:0] disabled:[--reveal-events:none] data-[static]:[--reveal:0] data-[static]:[--reveal-events:none]";

const ROLE_SKIN: Record<SetupRole, string> = {
  group: "setup-group-head group/setup-group-head aria-expanded:[&:not(:hover)]:bg-transparent",
  child: "",
  trigger:
    "setup-trigger-head group/setup-trigger-head group-data-[open]/setup-trigger:bg-transparent",
  add: "setup-add group/setup-add"
};

function setupRowAttributes({
  role,
  fixed = false,
  chevron = true
}: {
  role: SetupRole;
  fixed?: boolean;
  chevron?: boolean;
}): SetupRowAttributesResult {
  const parts = [LIST_ROW, BASE_SETUP_ROW];
  if (role !== "group") parts.push(CHILD_SETUP_ROW);
  if (ROLE_SKIN[role] !== "") parts.push(ROLE_SKIN[role]);
  return {
    className: parts.join(" "),
    "data-static": fixed ? "" : undefined,
    ...endMarks(chevron ? { kind: "chevron", node: undefined } : undefined)
  };
}

export function SetupRows({ children }: { children: ReactNode }): ReactElement {
  return (
    <div className="grid gap-0 motion-reduce:[&_.automation-setup-trigger\_\_remove]:transition-none">
      {children}
    </div>
  );
}

function SetupBody({ open, children }: { open: boolean; children: ReactNode }): ReactElement {
  return (
    <div
      className="grid grid-rows-[0fr] opacity-0 invisible [transition:grid-template-rows_var(--motion-snap)_var(--smooth-out),opacity_var(--motion-snap)_var(--smooth-out),visibility_0s_linear_var(--motion-snap)] group-data-[open]/setup-panel:grid-rows-[1fr] group-data-[open]/setup-panel:opacity-100 group-data-[open]/setup-panel:visible group-data-[open]/setup-panel:[transition:grid-template-rows_var(--motion-snap)_var(--smooth-out),opacity_var(--motion-snap)_var(--smooth-out),visibility_0s] motion-reduce:transition-none"
      inert={!open}
    >
      <div className="min-h-0 overflow-clip [overflow-clip-margin:var(--space-1-5)] grid gap-0">
        {children}
      </div>
    </div>
  );
}

export function SetupGroupFrame({
  open,
  head,
  children
}: {
  open: boolean;
  head: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="group/setup-panel" data-open={open || undefined}>
      {head}
      <SetupBody open={open}>{children}</SetupBody>
    </div>
  );
}

export function SetupTriggerFrame({
  open,
  head,
  children
}: {
  open: boolean;
  head: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <div
      className="automation-setup-trigger group/setup-panel group/setup-trigger relative transition-[background-color,box-shadow] duration-[var(--motion-snap)] ease-[var(--smooth-out)] data-[open]:bg-[var(--card)] data-[open]:shadow-sm data-[open]:[--reveal:1] data-[open]:[--reveal-events:auto] data-[open]:[--surface-inset:var(--space-2)] motion-reduce:transition-none"
      data-reveal-scope=""
      data-open={open || undefined}
      {...(open ? CORNER.fill : {})}
    >
      {head}
      <SetupBody open={open}>
        <div className="pt-0 pr-2 pb-2 pl-[calc(var(--space-2)+var(--icon-size)+var(--row-gap-wide))] [&_.automation-trigger-editor\_\_row:first-child]:pt-1.5">
          {children}
        </div>
      </SetupBody>
    </div>
  );
}

export function SetupChildren({
  children,
  onBlur
}: {
  children: ReactNode;
  onBlur: FocusEventHandler<HTMLDivElement>;
}): ReactElement {
  return (
    <div className="grid gap-0" onBlur={onBlur}>
      {children}
    </div>
  );
}

export function SetupReset({
  children,
  action
}: {
  children: ReactNode;
  action: ReactNode;
}): ReactElement {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
      {children}
      {action}
    </div>
  );
}

type SetupRowProps = Omit<ListRowProps, "as" | "role" | "className"> & {
  as?: "button" | "div";
  role?: SetupRole;
  static?: boolean;
  className?: string | undefined;
};

export function SetupRow({
  role = "child",
  static: fixed,
  className,
  ...props
}: SetupRowProps): ReactElement {
  const attrs = setupRowAttributes({
    role,
    fixed: fixed ?? false,
    chevron: role !== "add" && (props.end === undefined || props.end.place !== undefined)
  });
  return (
    <ListRow
      {...props}
      {...attrs}
      className={className ? `${attrs.className} ${className}` : attrs.className}
    />
  );
}

export function SetupLabel({
  icon: Icon,
  label,
  changed = false,
  depth = "child"
}: {
  icon?: ArdenIcon | undefined;
  label: string;
  changed?: boolean | undefined;
  depth?: SetupLabelDepth;
}): ReactElement {
  return (
    <span className="min-w-0 grid grid-cols-[var(--icon-size)_minmax(0,1fr)] items-center gap-[var(--row-gap-wide)] [&>svg]:text-muted [&>span]:min-w-0">
      <span
        aria-hidden
        className="inline-flex justify-center text-muted [.automation-setup-row--child_&]:[&>svg]:opacity-80 [.setup-add_&]:[&>svg]:opacity-100"
      >
        {Icon && <Icon size={depth === "group" ? ICON.MD : ICON.SM} />}
      </span>
      <span>
        <b className="inline-flex items-center gap-1.5 text-ink text-label font-medium whitespace-nowrap [.automation-setup-row--child_&]:text-ink-soft [.automation-setup-row--child_&]:font-normal group-data-[open]/setup-trigger:[.setup-trigger-head_&]:text-ink [.setup-add_&]:text-muted group-hover/setup-add:text-ink">
          {label}
          {changed && (
            <Badge tone="accent" shape="rounded">
              Changed
            </Badge>
          )}
        </b>
      </span>
    </span>
  );
}

type SetupLabelDepth = "group" | "child";

export function SetupValue({
  children,
  note,
  summary = false
}: {
  children: ReactNode;
  note?: ReactNode;
  summary?: boolean;
}): ReactElement {
  return (
    <EndSlot
      part="list-row"
      end={{
        kind: "chevron",
        node: (
          <span className='min-w-0 max-w-full justify-self-end inline-flex items-center gap-1.5 text-muted text-label transition-colors duration-[var(--motion-snap)] ease-[var(--smooth-out)] [&>span]:min-w-0 [&>span]:truncate [&_[data-set]]:text-ink-soft [&_em]:not-italic [&>svg]:flex-none [&>svg]:transition-[rotate,opacity] [&>svg]:duration-[var(--motion-snap)] [&>svg]:ease-[var(--smooth-out)] motion-reduce:[&>svg]:transition-none group-[:is(:hover,[data-popup-open]):not(:disabled,[data-static])]/setup-row:text-ink group-[&[aria-haspopup][aria-expanded="true"]]/setup-child:text-ink [.setup-group-head_&]:inline-grid [.setup-group-head_&]:grid-cols-[minmax(0,auto)_auto] [.setup-group-head_&]:[&>span]:[grid-area:1/1] [.setup-group-head_&]:[&>span]:justify-self-end [.setup-group-head_&]:[&>span]:max-w-full [.setup-group-head_&]:[&>span]:text-right [.setup-group-head_&]:[&>span]:transition-opacity [.setup-group-head_&]:[&>span]:duration-[var(--motion-snap)] [.setup-group-head_&]:[&>span]:ease-[var(--smooth-out)] motion-reduce:[.setup-group-head_&]:[&>span]:transition-none [.setup-group-head_&]:[&>svg]:[grid-area:1/2] group-aria-expanded/setup-group-head:[&>svg]:rotate-180 [.setup-trigger-head_&]:[&>svg]:invisible [.setup-trigger-head_&]:[&>span]:transition-opacity [.setup-trigger-head_&]:[&>span]:duration-[var(--motion-snap)] [.setup-trigger-head_&]:[&>span]:ease-[var(--smooth-out)] group-data-[open]/setup-trigger:[.setup-trigger-head_&]:[&>span]:opacity-0'>
            <span
              className={
                summary
                  ? "inline-flex gap-2 group-aria-expanded/setup-group-head:opacity-0"
                  : undefined
              }
            >
              {children}
            </span>
            {summary && (
              <span className="opacity-0 group-aria-expanded/setup-group-head:opacity-100">
                {note}
              </span>
            )}
            <ChevronDown size={ICON.XS} aria-hidden data-reveal={summary ? undefined : ""} />
          </span>
        )
      }}
    />
  );
}

export function SetupRowContent({
  icon,
  label,
  value,
  changed,
  set
}: {
  icon?: ArdenIcon | undefined;
  label: string;
  value: ReactNode;
  changed?: boolean;
  set?: boolean;
}): ReactElement {
  return (
    <>
      <SetupLabel icon={icon} label={label} changed={changed} />
      <SetupValue>
        <span data-set={set || undefined}>{value}</span>
      </SetupValue>
    </>
  );
}
