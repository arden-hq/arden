import type { FocusEventHandler, ReactElement, ReactNode } from "react";
import { ChevronDown, type ArdenIcon } from "@/components/icons";
import { Badge } from "@/components/ui/Badge";
import { ListRow, type ListRowProps } from "@/components/ui/ListRow";
import { EndSlot } from "@/components/ui/EndSlot";
import { setupRowAttributes, type SetupRole } from "./setupRowAttributes";
import { ICON } from "@/lib/theme/icons";
import { CORNER } from "./corners";
import { SETUP_ROLE } from "@/components/layout/setupRowAttributes";

export function SetupRows({ children }: { children: ReactNode }): ReactElement {
  return <div className="automation-setup">{children}</div>;
}

function SetupBody({ open, children }: { open: boolean; children: ReactNode }): ReactElement {
  return (
    <div className="automation-setup-body" inert={!open}>
      <div className="automation-setup-body__in">{children}</div>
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
    <div className="automation-setup-group" data-open={open || undefined}>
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
      className="automation-setup-trigger"
      data-reveal-scope=""
      data-open={open || undefined}
      {...(open ? CORNER.fill : {})}
    >
      {head}
      <SetupBody open={open}>
        <div className="automation-setup-trigger__editor">{children}</div>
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
    <div className="automation-setup-triggers" onBlur={onBlur}>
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
    <div className="automation-setup-row-reset">
      {children}
      {action}
    </div>
  );
}

type SetupRowProps = Pick<
  ListRowProps,
  "disabled" | "onClick" | "title" | "end" | "aria-expanded" | "aria-haspopup" | "children"
> & {
  as?: "button" | "div";
  role?: SetupRole;
  static?: boolean;
};

export function SetupRow({ role = "child", static: fixed, ...props }: SetupRowProps): ReactElement {
  return (
    <ListRow
      {...props}
      {...setupRowAttributes({
        role,
        fixed: fixed ?? false,
        chevron:
          role !== SETUP_ROLE.add && (props.end === undefined || props.end.place !== undefined)
      })}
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
    <span className="automation-setup-row__label">
      <span aria-hidden className="automation-setup-row__detail-icon">
        {Icon && <Icon size={depth === SETUP_LABEL_DEPTH.group ? ICON.MD : ICON.SM} />}
      </span>
      <span>
        <b>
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

const SETUP_LABEL_DEPTH = { group: "group", child: "child" } as const;
type SetupLabelDepth = (typeof SETUP_LABEL_DEPTH)[keyof typeof SETUP_LABEL_DEPTH];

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
          <span className="automation-setup-row__value">
            <span className={summary ? "automation-setup-group__summary" : undefined}>
              {children}
            </span>
            {summary && <span className="automation-setup-group__note">{note}</span>}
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
