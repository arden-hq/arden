import type { ComponentPropsWithoutRef, ReactNode } from "react";
import clsx from "clsx";
import { SystemSheet } from "@/components/ui/SystemSheet";
import { withCssVars } from "@/lib/dom/cssVars";

export function ExpandSheet({
  open,
  onClose,
  title,
  fill = false,
  children
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly title: string;
  readonly fill?: boolean;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <SystemSheet open={open} onClose={onClose} title={title} ariaLabel={title} fill={fill}>
      {children}
    </SystemSheet>
  );
}

export function HoverActions({
  pinned = false,
  side = "end",
  placement = "inset",
  className,
  style,
  children,
  ...rest
}: {
  readonly pinned?: boolean;
  readonly side?: "start" | "end";
  readonly placement?: "inset" | "edge";
  readonly children?: ReactNode;
} & Omit<ComponentPropsWithoutRef<"div">, "children">): React.JSX.Element {
  const tray = (
    <div
      {...rest}
      data-reveal
      style={
        pinned ? { ...style, ...withCssVars({ "--reveal": 1, "--reveal-events": "auto" }) } : style
      }
      className={clsx(
        "absolute z-10 arden-icon-row rounded-control bg-[var(--card)] p-0.5 shadow-[var(--control-shadow)] empty:p-0 empty:shadow-none",
        placement === "inset" ? "top-1.5" : "-top-3.5",
        side === "end" ? "end-2" : "start-2",
        placement === "edge" &&
          (side === "end"
            ? "translate-x-[max(0px,calc(100%-100cqw+--spacing(4)))]"
            : "translate-x-[min(0px,calc(100cqw-100%-(--spacing(4))))]"),
        className
      )}
    >
      {children}
    </div>
  );
  if (placement === "inset") return tray;
  return (
    <div className="sticky top-[var(--hover-actions-top,--spacing(3.5))] z-10 h-0 @container">
      {tray}
    </div>
  );
}
