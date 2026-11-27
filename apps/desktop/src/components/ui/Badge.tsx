import "@/components/layout/hit-reach.css";
import type { CSSProperties, ReactNode, Ref } from "react";
import clsx from "clsx";
import { X } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import type { BadgeTone } from "@/components/ui/pill";

type BadgeVariant = "filled" | "outline" | "ghost";

const TONE_INK: Record<BadgeTone, string> = {
  neutral: "text-muted",
  accent: "text-[var(--accent-ink)]",
  ok: "text-ok",
  warn: "text-warn",
  bad: "text-bad"
};

const TONE_FILL: Record<BadgeTone, string> = {
  neutral: "bg-[var(--well)]",
  accent: "bg-accent-soft",
  ok: "bg-[var(--success-bg)]",
  warn: "bg-[var(--warning-bg)]",
  bad: "bg-[var(--danger-bg)]"
};

const TONE_LINE: Record<BadgeTone, string> = {
  neutral: "shadow-[inset_0_0_0_var(--border-width)_var(--line)]",
  accent:
    "shadow-[inset_0_0_0_var(--border-width)_color-mix(in_oklab,var(--accent)_15%,transparent)]",
  ok: "shadow-[inset_0_0_0_var(--border-width)_var(--success-line)]",
  warn: "shadow-[inset_0_0_0_var(--border-width)_var(--warning-line)]",
  bad: "shadow-[inset_0_0_0_var(--border-width)_var(--danger-line)]"
};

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

function sizeClasses(
  size: "xs" | "sm" | "md" | "lg",
  variant: BadgeVariant,
  hasIcon: boolean,
  wrap: boolean,
  onMedia: boolean
): string {
  if (onMedia) {
    return "h-auto py-0 px-1.5 rounded-control bg-[var(--media-scrim-ground)] text-white [font:var(--type-meta)] tracking-normal";
  }
  if (size === "lg") {
    let pad = hasIcon ? "pl-[var(--pill-pad-lead)] pr-[var(--pill-pad)]" : "px-[var(--pill-pad)]";
    if (variant === "ghost") pad = "px-0";
    return clsx(
      "min-h-[var(--pill-height)] gap-[var(--pill-gap)] rounded-[var(--pill-radius)] [font:var(--type-pill)] tracking-normal tabular-nums [&_svg]:size-[var(--pill-icon)] [&_svg]:flex-none [&_small]:text-[length:var(--text-metadata)] [&_small]:opacity-80",
      pad,
      wrap && "py-[max(0px,calc((var(--pill-height)-1lh)/2))]"
    );
  }
  const baseType =
    "gap-1 text-[length:var(--text-metadata)] font-medium leading-[var(--leading-metadata)] tracking-[var(--tracking-badge)]";
  if (size === "xs") {
    return clsx(baseType, "h-4", variant === "ghost" ? "px-0" : "px-1");
  }
  if (size === "md") {
    let pad = hasIcon ? "pl-1.5 pr-2" : "px-2";
    if (variant === "ghost") pad = "px-0";
    return clsx(baseType, "min-h-5.5", pad);
  }
  let pad = hasIcon ? "pl-1 pr-1.5" : "px-1.5";
  if (variant === "ghost") pad = "px-0";
  return clsx(baseType, "h-4.5", pad);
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
  const hasIcon = icon != null;
  const lgGhost = size === "lg" && variant === "ghost" && !onMedia;
  let colorClass = TONE_INK[tone];
  if (onMedia) colorClass = "";
  else if (strong || lgGhost) colorClass = "text-ink";
  let radiusClass = "";
  if (!onMedia && size !== "lg") {
    radiusClass = shape === "rounded" ? "rounded-tag" : "rounded-control";
  }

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
      data-icon={hasIcon || undefined}
      data-removable={onRemove !== undefined || undefined}
      className={clsx(
        "badge inline-flex max-w-full flex-none justify-self-start items-center",
        wrap ? "whitespace-normal [overflow-wrap:anywhere]" : "whitespace-nowrap",
        truncate && "min-w-0",
        radiusClass,
        sizeClasses(size, variant, hasIcon, wrap, onMedia),
        colorClass,
        !onMedia && variant === "filled" && TONE_FILL[tone],
        !onMedia && variant === "outline" && TONE_LINE[tone],
        inheritText && "[font:inherit]",
        className
      )}
    >
      {hasIcon && (
        <span className={clsx("inline-flex shrink-0", lgGhost && TONE_INK[tone])}>{icon}</span>
      )}
      {truncate ? <span className="min-w-0 truncate">{children}</span> : children}
      {onRemove !== undefined && (
        <button
          type="button"
          className="relative inline-grid place-items-center flex-none rounded-mark text-inherit transition-[color,background] duration-[var(--motion-snap)] ease-[var(--smooth-out)] hover:text-ink hover:bg-[var(--state-hover-bg)]"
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
