import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import clsx from "clsx";
import { X } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";

type ChipVariant = "ghost" | "filled" | "outline" | "well";
type ChipTone = "neutral" | "accent" | "ink";

interface ChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "type"> {
  children: ReactNode;
  active?: boolean;
  variant?: ChipVariant;
  tone?: ChipTone;
  size?: ChipSize;
  leading?: ReactNode;
  trailing?: ReactNode;
  removable?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

const sizeClass: Record<ChipSize, string> = {
  sm: "h-[var(--control-size-sm)] text-[length:var(--text-label)] gap-1.5 rounded-control",
  md: "h-[var(--control-size-md)] text-[length:var(--text-label)] gap-1.5 rounded-control"
};

type ChipSide = "left" | "right";
const TEXT_SIDE: Record<ChipSide, string> = { left: "pl-2.5", right: "pr-2.5" };
const ICON_SIDE: Record<ChipSide, string> = { left: "pl-[7px]", right: "pr-[7px]" };

function styleFor(variant: ChipVariant, tone: ChipTone, active: boolean): string {
  if (variant === "outline")
    return "text-muted shadow-[inset_0_0_0_var(--border-width)_var(--line-strong)] hover:bg-fill-hover hover:text-ink";
  if (variant === "well")
    return "bg-[var(--panel-soft)] text-ink hover:bg-[var(--state-selected-bg)]";
  if (variant === "filled") {
    if (tone === "accent") return "bg-accent text-[color:var(--on-accent)]";
    if (tone === "ink") return "bg-ink text-[color:var(--paper)]";
    return "bg-surface text-ink border border-line";
  }
  if (!active) {
    return "border border-transparent text-muted hover:bg-fill-hover hover:text-ink";
  }
  if (tone === "accent")
    return "border border-transparent bg-accent-soft text-[color:var(--accent-ink)] hover:opacity-90";
  if (tone === "ink") return "border border-transparent bg-ink text-on-ink";
  return "bg-surface text-ink shadow-[var(--shadow-sm)] border border-line";
}

export function Chip({
  children,
  active = false,
  variant = "ghost",
  tone = "neutral",
  size = "sm",
  leading,
  trailing: trailingNode,
  removable = false,
  disabled,
  className,
  ref,
  ...rest
}: ChipProps): React.JSX.Element {
  const trailing = removable ? <X size={ICON.XS} aria-hidden /> : trailingNode;
  const ariaPressed = rest["aria-pressed"] ?? active;
  return (
    <button
      ref={ref}
      type="button"
      disabled={disabled}
      aria-pressed={ariaPressed}
      data-size={size}
      data-tone={tone}
      {...rest}
      className={clsx(
        "chip inline-flex items-center tracking-[var(--tracking-title)] transition-[background-color,border-color,box-shadow,color,transform,scale] duration-check ease-out select-none active:scale-[var(--press-scale)]",
        sizeClass[size],
        leading != null ? ICON_SIDE.left : TEXT_SIDE.left,
        trailing != null ? ICON_SIDE.right : TEXT_SIDE.right,
        styleFor(variant, tone, active),
        disabled && "cursor-not-allowed pointer-events-none active:scale-100",
        className
      )}
    >
      {leading != null && <span className="inline-flex shrink-0">{leading}</span>}
      {children}
      {trailing != null && <span className="inline-flex shrink-0">{trailing}</span>}
    </button>
  );
}

type ChipSize = "sm" | "md";
