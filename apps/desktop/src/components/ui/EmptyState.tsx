import { ICON } from "@/lib/theme/icons";
import type { ComponentType, ReactNode } from "react";
import { Inbox } from "@/components/icons";
import clsx from "clsx";
import "@/components/layout/empty-message.css";
import { CHIP_SIZE } from "@/components/ui/ChipValues";

type EmptyStateProps = {
  icon?:
    | ComponentType<{ size?: number | string; strokeWidth?: number; className?: string }>
    | undefined;
  children: ReactNode;
  action?: ReactNode | undefined;
  size?: "sm" | "md" | undefined;
  height: "detail" | "empty";
};

function EmptyState({
  icon: Icon = Inbox,
  children,
  action,
  size = "md",
  height
}: EmptyStateProps) {
  const sm = size === CHIP_SIZE.sm;
  return (
    <div
      className="placeholder-layout"
      data-placeholder-height={height}
      data-placeholder-size={size}
    >
      <div className="placeholder-layout__content">
        <div
          className={clsx(
            "grid place-items-center rounded-house bg-surface-soft text-muted",
            sm ? "size-9" : "size-12"
          )}
        >
          <Icon size={sm ? ICON.MD : ICON.XL} />
        </div>
        <div className="text-sm text-muted">{children}</div>
        {action && <div>{action}</div>}
      </div>
    </div>
  );
}

export function DetailPlaceholder({
  children,
  icon,
  action
}: {
  children: ReactNode;
  icon?: EmptyStateProps["icon"];
  action?: ReactNode;
}): React.JSX.Element {
  return (
    <EmptyState icon={icon} action={action} height="detail">
      {children}
    </EmptyState>
  );
}

export function Empty({
  children,
  icon,
  action
}: {
  children: ReactNode;
  icon?: EmptyStateProps["icon"];
  action?: ReactNode;
}): React.JSX.Element {
  return (
    <EmptyState icon={icon} action={action} height="empty">
      {children}
    </EmptyState>
  );
}
