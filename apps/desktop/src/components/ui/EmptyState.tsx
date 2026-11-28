import { ICON } from "@/lib/theme/icons";
import type { ComponentType, ReactNode } from "react";
import { Inbox } from "@/components/icons";
import clsx from "clsx";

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
  const sm = size === "sm";
  return (
    <div
      className={clsx(
        "grid place-items-center px-6 text-center",
        height === "detail" ? "h-full" : "min-h-50"
      )}
      data-placeholder-height={height}
      data-placeholder-size={size}
    >
      <div
        className={clsx(
          "flex max-w-65 flex-col items-center [&>:last-child:not(:nth-child(2))]:pt-1",
          sm ? "gap-2.5" : "gap-3"
        )}
      >
        <div
          className={clsx(
            "grid place-items-center rounded-house bg-surface-soft text-muted",
            sm ? "size-9" : "size-12"
          )}
        >
          <Icon size={sm ? ICON.MD : ICON.XL} />
        </div>
        <div className="text-fixed-label leading-[calc(1.25/0.875)] text-muted">{children}</div>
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
