import "@/components/layout/hit-reach.css";
import "@/components/layout/badge-on-media.css";
import type { CSSProperties, ReactNode, Ref } from "react";
import clsx from "clsx";
import { X } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import type { BadgeTone } from "@/components/ui/pill";

type BadgeVariant = "filled" | "outline" | "ghost";

interface BadgeProps {
  children: ReactNode;
  tone?: BadgeTone;
  size?: "xs" | "sm" | "md" | "lg";
  shape?: "pill" | "rounded";
  variant?: BadgeVariant;
  icon?: ReactNode;
  onRemove?: (() => void) | undefined;
  removeLabel?: string;
  truncate?: boolean;
  inheritText?: boolean;
  wrap?: boolean;
  strong?: boolean;
  onMedia?: boolean;
  className?: string;
  style?: CSSProperties;
  title?: string;
  ref?: Ref<HTMLSpanElement>;
}

export function Badge({
  children,
  tone = "neutral",
  size = "sm",
  shape = "pill",
  variant = "filled",
  icon,
  onRemove,
  removeLabel = "Remove",
  truncate = false,
  inheritText = false,
  wrap = false,
  strong = false,
  onMedia = false,
  className,
  style,
  title,
  ref
}: BadgeProps): React.JSX.Element {
  return (
    <span
      ref={ref}
      style={style}
      title={title}
      data-tone={tone}
      data-size={size}
      data-shape={shape}
      data-variant={variant}
      data-truncate={truncate || undefined}
      data-inherit-text={inheritText || undefined}
      data-wrap={wrap || undefined}
      data-on-media={onMedia || undefined}
      data-strong={strong || undefined}
      data-icon={icon != null || undefined}
      data-removable={onRemove !== undefined || undefined}
      className={clsx("badge", className)}
    >
      {icon != null && <span className="badge__icon inline-flex shrink-0">{icon}</span>}
      {truncate ? <span className="badge__label">{children}</span> : children}
      {onRemove !== undefined && (
        <button
          type="button"
          className="badge__remove"
          data-hit="24"
          data-hit-reach="badge"
          aria-label={removeLabel}
          onClick={onRemove}
        >
          <X size={ICON.XS} aria-hidden />
        </button>
      )}
    </span>
  );
}
