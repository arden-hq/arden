import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import clsx from "clsx";
import { X } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { CHIP_SIZE, type ChipSize } from "@/components/ui/ChipValues";

const CHIP_VARIANT = {
  ghost: "ghost",
  filled: "filled",
  outline: "outline",
  well: "well"
} as const;
type ChipVariant = (typeof CHIP_VARIANT)[keyof typeof CHIP_VARIANT];
const CHIP_TONE = { neutral: "neutral", accent: "accent", ink: "ink" } as const;
type ChipTone = (typeof CHIP_TONE)[keyof typeof CHIP_TONE];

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
  if (variant === CHIP_VARIANT.outline)
    return "text-muted shadow-[inset_0_0_0_var(--border-width)_var(--line-strong)] hover:bg-fill-hover hover:text-ink";
  if (variant === CHIP_VARIANT.well)
    return "bg-[var(--panel-soft)] text-ink hover:bg-[var(--state-selected-bg)]";
  if (variant === CHIP_VARIANT.filled) {
    if (tone === CHIP_TONE.accent || tone === CHIP_TONE.ink)
      return "bg-[var(--badge-solid)] text-[var(--badge-on)]";
    return "bg-surface text-ink border border-line";
  }
  if (!active) {
    return "border border-transparent text-muted hover:bg-fill-hover hover:text-ink";
  }
  if (tone === CHIP_TONE.accent)
    return "border border-transparent bg-[var(--badge-fill)] text-[var(--badge-ink)] hover:opacity-90";
  if (tone === CHIP_TONE.ink) return "border border-transparent bg-ink text-on-ink";
  return "bg-surface text-ink shadow-[var(--shadow-sm)] border border-line";
}

export function Chip({
  children,
  active = false,
  variant = "ghost",
  tone = "neutral",
  size = CHIP_SIZE.sm,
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
