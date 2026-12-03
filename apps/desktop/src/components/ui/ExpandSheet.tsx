import type { ComponentPropsWithoutRef, ReactNode } from "react";
import clsx from "clsx";
import { SystemSheet } from "@/components/ui/SystemSheet";
import { withCssVars } from "@/lib/dom/cssVars";
import { type InlineEdge } from "@/lib/dom/placement";
import "./hover-actions.css";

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
  readonly side?: InlineEdge;
  readonly placement?: HoverActionsPlacement;
  readonly children?: ReactNode;
} & Omit<ComponentPropsWithoutRef<"div">, "children">): React.JSX.Element {
  const tray = (
    <div
      {...rest}
      data-reveal
      data-side={placement === "side" ? side : undefined}
      style={
        pinned ? { ...style, ...withCssVars({ "--reveal": 1, "--reveal-events": "auto" }) } : style
      }
      className={clsx(
        "arden-icon-row",
        placement === "inset"
          ? INSET_TRAY[side]
          : "hover-actions-side whitespace-nowrap [--control-size-sm:var(--space-6)] [--icon-size:var(--trail-glyph)] type-trail",
        className
      )}
    >
      {children}
    </div>
  );
  if (placement === "inset") return tray;
  return (
    <div className="hover-actions-track" data-side={side}>
      {tray}
    </div>
  );
}

type HoverActionsPlacement = "inset" | "side";

const INSET_TRAY: Record<InlineEdge, string> = {
  end: "absolute z-10 top-1.5 end-2 rounded-control bg-[var(--card)] p-0.5 shadow-[var(--control-shadow)] empty:p-0 empty:shadow-none",
  start:
    "absolute z-10 top-1.5 start-2 rounded-control bg-[var(--card)] p-0.5 shadow-[var(--control-shadow)] empty:p-0 empty:shadow-none"
};
