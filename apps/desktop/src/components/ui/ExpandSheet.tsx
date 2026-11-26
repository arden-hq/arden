import type { ComponentPropsWithoutRef, ReactNode } from "react";
import clsx from "clsx";
import { SystemSheet } from "@/components/ui/SystemSheet";
import { withCssVars } from "@/lib/dom/cssVars";
import { type InlineEdge, PLACEMENT } from "@/lib/dom/placement";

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
      style={
        pinned ? { ...style, ...withCssVars({ "--reveal": 1, "--reveal-events": "auto" }) } : style
      }
      className={clsx(
        "absolute z-10 arden-icon-row rounded-control bg-[var(--card)] p-0.5 shadow-[var(--control-shadow)] empty:p-0 empty:shadow-none",
        placement === HOVER_ACTIONS_PLACEMENT.inset
          ? "top-1.5"
          : "-top-3.5 min-h-[calc(var(--space-6)+var(--space-1))] whitespace-nowrap [--control-size-sm:var(--space-6)] [--icon-size:var(--trail-glyph)] [font:var(--type-trail)]",
        side === PLACEMENT.end ? "end-2" : "start-2",
        placement === HOVER_ACTIONS_PLACEMENT.edge &&
          (side === PLACEMENT.end
            ? "translate-x-[max(0px,calc(100%-100cqw+--spacing(4)))]"
            : "translate-x-[min(0px,calc(100cqw-100%-(--spacing(4))))]"),
        className
      )}
    >
      {children}
    </div>
  );
  if (placement === HOVER_ACTIONS_PLACEMENT.inset) return tray;
  return (
    <div className="sticky top-[var(--hover-actions-top,--spacing(3.5))] z-10 h-0 @container">
      {tray}
    </div>
  );
}

const HOVER_ACTIONS_PLACEMENT = { inset: "inset", edge: "edge" } as const;
type HoverActionsPlacement = (typeof HOVER_ACTIONS_PLACEMENT)[keyof typeof HOVER_ACTIONS_PLACEMENT];
