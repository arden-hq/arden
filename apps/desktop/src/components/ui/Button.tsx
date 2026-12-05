import "@/components/layout/push.css";
import {
  createElement,
  useImperativeHandle,
  type ButtonHTMLAttributes,
  type ReactElement,
  type Ref,
  type ReactNode
} from "react";
import clsx from "clsx";
import type { ArdenIcon } from "@/components/icons";
import { Spinner } from "@/components/ui/Spinner";
import { Tooltip, type TooltipSide } from "@/components/ui/Tooltip";
import { useLabelWidth } from "@/hooks/useLabelWidth";
import { useMergedRef } from "@/hooks/useMergedRef";
import { useTruncatedWithin } from "@/hooks/useTruncated";
import { ariaShortcut } from "@/lib/format/shortcut";
import { Kbd } from "@/components/ui/Kbd";
import { ICON } from "@/lib/theme/icons";

type ButtonVariant = "primary" | "secondary" | "ghost" | "quiet" | "outline" | "danger" | "bare";
type ButtonTone = "danger" | "accent";
type ButtonSize = "2xs" | "xs" | "sm" | "md" | "lg";
type IconTone = "muted" | "faint" | "primary" | "secondary";
type ButtonIcon = ArdenIcon | ReactElement;

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "title"> {
  ref?: Ref<HTMLButtonElement> | undefined;
  variant?: ButtonVariant | undefined;
  tone?: "danger" | "accent" | undefined;
  size?: ButtonSize | undefined;
  animateLabelWidth?: boolean | undefined;
  textRole?: ButtonPropsTextRole | undefined;
  leadingIcon?: ButtonIcon | undefined;
  trailingIcon?: ButtonIcon | undefined;
  active?: boolean | undefined;
  steady?: boolean | "compact" | undefined;
  push?: boolean | undefined;
  children?: ReactNode | undefined;
  iconOnly?: boolean | undefined;
  iconFootprint?: ButtonPropsIconFootprint | undefined;
  iconTone?: IconTone | undefined;
  shape?: "square" | "circle" | undefined;
  danger?: boolean | undefined;
  busy?: boolean | undefined;
  tooltip?: ReactNode | undefined;
  shortcut?: string | readonly string[] | undefined;
  showShortcut?: boolean | undefined;
  disabledReason?: string | undefined;
  title?: ReactNode | undefined;
  tooltipSide?: TooltipSide | undefined;
  tooltipDisabled?: boolean | undefined;
  tooltipOpen?: boolean | undefined;
}

type ButtonPropsIconFootprint = "inline" | "row" | "padded";

type ButtonPropsTextRole = "metadata" | "inline" | "add" | "toolbar" | "link" | "name";

const BUTTON_ICON_PX = ICON.MD;

const ICON_SIZE_CLASS: Record<ButtonSize, string> = {
  "2xs": "[--icon-button-size:var(--control-size-2xs)]",
  xs: "[--icon-button-size:var(--control-size-xs)]",
  sm: "[--icon-button-size:var(--control-size-sm)]",
  md: "[--icon-button-size:var(--control-size-md)]",
  lg: "[--icon-button-size:var(--control-size-lg)]"
};

const ICON_FOOTPRINT_CLASS: Record<ButtonPropsIconFootprint, string> = {
  inline:
    "[--icon-size:var(--control-lane-inline-glyph)] [--icon-button-size:var(--control-lane-inline-width)] w-[var(--control-lane-inline-width)] h-[var(--control-lane-inline-height)] rounded-[var(--end-control-radius,var(--r-tag))]",
  row: "[--icon-size:var(--control-lane-row-glyph)] [--icon-button-size:var(--control-lane-row-width)] w-[var(--control-lane-row-width)] h-[var(--control-lane-row-height)] rounded-tag",
  padded:
    "[--icon-button-size:calc(var(--icon-size)+var(--button-pad-inline-sm)*2)] w-[calc(var(--icon-size)+var(--button-pad-inline-sm)*2)] h-[var(--control-size-sm)]"
};

const ICON_TONE_CLASS: Record<IconTone, string> = {
  muted:
    "text-muted hover:not-aria-[disabled=true]:not-aria-[busy=true]:text-ink hover:not-aria-[disabled=true]:not-aria-[busy=true]:bg-[var(--state-hover-bg)]",
  faint:
    "text-muted hover:not-aria-[disabled=true]:not-aria-[busy=true]:text-ink hover:not-aria-[disabled=true]:not-aria-[busy=true]:bg-[var(--state-hover-bg)]",
  primary:
    "text-[color:var(--on-action)] bg-[var(--action)] hover:not-aria-[disabled=true]:not-aria-[busy=true]:text-[color:var(--on-action)] hover:not-aria-[disabled=true]:not-aria-[busy=true]:bg-[var(--action-hover)]",
  secondary:
    "text-ink bg-[var(--control-bg)] shadow-[var(--control-shadow)] hover:not-aria-[disabled=true]:not-aria-[busy=true]:text-ink hover:not-aria-[disabled=true]:not-aria-[busy=true]:bg-[var(--control-hover-bg)]"
};

const BUTTON_SIZE_HEIGHT: Record<ButtonSize, string> = {
  "2xs": "min-h-[var(--control-size-2xs)]",
  xs: "min-h-[var(--control-size-xs)]",
  sm: "min-h-[var(--control-size-sm)]",
  md: "min-h-[var(--control-size-md)]",
  lg: "min-h-[var(--control-size-lg)]"
};

const BUTTON_SIZE_RADIUS: Record<ButtonSize, string> = {
  "2xs": "rounded-tag",
  xs: "rounded-control-xs",
  sm: "rounded-[var(--end-value-radius,var(--r-control))]",
  md: "rounded-[var(--end-value-radius,var(--r-control))]",
  lg: "rounded-[var(--end-value-radius,var(--r-control))]"
};

const ICON_SIZE_RADIUS: Record<ButtonSize, string> = {
  "2xs": "rounded-[var(--end-control-radius,var(--r-tag))]",
  xs: "rounded-[var(--end-control-radius,var(--r-control-xs))]",
  sm: "rounded-[var(--end-control-radius,var(--r-icon))]",
  md: "rounded-[var(--end-control-radius,var(--r-icon))]",
  lg: "rounded-[var(--end-control-radius,var(--r-icon))]"
};

const BUTTON_PAD_START: Record<ButtonSize, string> = {
  "2xs": "ps-2 [--hang-start:var(--space-2)]",
  xs: "ps-2 [--hang-start:var(--space-2)]",
  sm: "ps-[var(--button-pad-inline-sm)] [--hang-start:var(--button-pad-inline-sm)]",
  md: "ps-[0.8125rem] [--hang-start:0.8125rem]",
  lg: "ps-[0.8125rem] [--hang-start:0.8125rem]"
};

const BUTTON_PAD_END: Record<ButtonSize, string> = {
  "2xs": "pe-2 [--hang-end:var(--space-2)]",
  xs: "pe-2 [--hang-end:var(--space-2)]",
  sm: "pe-[var(--button-pad-inline-sm)] [--hang-end:var(--button-pad-inline-sm)]",
  md: "pe-[0.8125rem] [--hang-end:0.8125rem]",
  lg: "pe-[0.8125rem] [--hang-end:0.8125rem]"
};

const BUTTON_VARIANT_TEXT: Record<Exclude<ButtonVariant, "bare">, string> = {
  secondary: "text-ink",
  primary: "text-[color:var(--on-action)]",
  ghost: "text-muted",
  quiet: "text-ink-soft hover:not-aria-[disabled=true]:not-aria-[busy=true]:text-ink",
  outline: "text-ink",
  danger: "text-bad"
};

const BUTTON_VARIANT_SURFACE: Record<Exclude<ButtonVariant, "bare">, string> = {
  secondary:
    "bg-[var(--control-bg)] shadow-[var(--control-shadow)] hover:not-aria-[disabled=true]:not-aria-[busy=true]:bg-[var(--control-hover-bg)]",
  primary:
    "bg-[var(--action)] shadow-none hover:not-aria-[disabled=true]:not-aria-[busy=true]:bg-[var(--action-hover)]",
  ghost:
    "[--hang-ink:1] bg-transparent shadow-none hover:not-aria-[disabled=true]:not-aria-[busy=true]:bg-[var(--state-hover-bg)]",
  quiet:
    "bg-[var(--well)] shadow-[inset_0_0_0_var(--border-width)_var(--control-line)] hover:not-aria-[disabled=true]:not-aria-[busy=true]:bg-[var(--state-selected-bg)]",
  outline:
    "px-2.5 [--hang-start:var(--space-2-5)] [--hang-end:var(--space-2-5)] bg-[var(--paper)] shadow-[inset_0_0_0_var(--border-width)_var(--line-strong)] text-[length:var(--text-metadata)] hover:not-aria-[disabled=true]:not-aria-[busy=true]:bg-[color-mix(in_oklab,var(--ink)_6%,var(--paper))]",
  danger:
    "[--hang-ink:1] bg-transparent shadow-none hover:not-aria-[disabled=true]:not-aria-[busy=true]:bg-[var(--danger-bg)]"
};

const BUTTON_TEXT_ROLE_CLASS: Record<ButtonPropsTextRole, string> = {
  metadata:
    "px-[var(--button-pad-inline-metadata)] [--hang-start:var(--button-pad-inline-metadata)] [--hang-end:var(--button-pad-inline-metadata)] [--hang-ink:1] min-h-0 bg-transparent shadow-none type-[inherit] text-[length:var(--text-metadata)] font-normal cursor-pointer hover:not-aria-[disabled=true]:not-aria-[busy=true]:bg-transparent hover:not-aria-[disabled=true]:not-aria-[busy=true]:shadow-none active:transform-none",
  inline:
    "px-[var(--button-pad-inline-metadata)] [--hang-start:var(--button-pad-inline-metadata)] [--hang-end:var(--button-pad-inline-metadata)] [--hang-ink:1] min-h-0 bg-transparent shadow-none type-[var(--weight-medium)_var(--text-label)/1.2_var(--sans)] cursor-pointer hover:not-aria-[disabled=true]:not-aria-[busy=true]:bg-transparent hover:not-aria-[disabled=true]:not-aria-[busy=true]:shadow-none active:transform-none",
  add: "",
  toolbar: "",
  link: "px-0 [--hang-start:0px] [--hang-end:0px] min-h-0 border-0 bg-transparent shadow-none type-label underline decoration-line-strong underline-offset-[3px] cursor-pointer hover:not-aria-[disabled=true]:not-aria-[busy=true]:bg-transparent hover:not-aria-[disabled=true]:not-aria-[busy=true]:shadow-none",
  name: "px-0 [--hang-start:0px] [--hang-end:0px] min-h-0 min-w-0 overflow-hidden border-0 bg-transparent shadow-none type-[inherit] text-left text-ellipsis whitespace-nowrap cursor-pointer hover:not-aria-[disabled=true]:not-aria-[busy=true]:bg-transparent hover:not-aria-[disabled=true]:not-aria-[busy=true]:underline hover:not-aria-[disabled=true]:not-aria-[busy=true]:underline-offset-[3px]"
};

const BUTTON_TEXT_ROLE_COLOR: Partial<Record<ButtonPropsTextRole, string>> = {
  metadata: "text-muted hover:not-aria-[disabled=true]:not-aria-[busy=true]:text-ink",
  inline: "text-muted hover:not-aria-[disabled=true]:not-aria-[busy=true]:text-ink",
  link: "text-muted hover:not-aria-[disabled=true]:not-aria-[busy=true]:text-ink",
  name: "text-inherit hover:not-aria-[disabled=true]:not-aria-[busy=true]:text-inherit"
};

const ICON_BUTTON_CLASS = String.raw`arden-icon-button [--hang-start:calc((var(--icon-button-size)-var(--icon-size))/2+var(--control-glyph-bearing))] [--hang-end:calc((var(--icon-button-size)-var(--icon-size))/2+var(--control-glyph-bearing))] relative grid place-items-center flex-none p-0 transition-[background,color,transform] duration-fast ease-out active:not-aria-[disabled=true]:not-aria-[busy=true]:scale-[var(--press-scale)] aria-[disabled=true]:cursor-default disabled:cursor-not-allowed disabled:transform-none aria-[busy=true]:disabled:cursor-wait focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)] [&>svg]:size-[var(--icon-size)] [&>.t-icon-swap]:size-[var(--icon-size)] [&_.t-icon]:size-[var(--icon-size)] [&_.t-icon>svg]:size-[var(--icon-size)] [&_.t-icon]:items-center [&_.t-icon]:justify-center [.line\_\_end_&]:shrink-0 [[data-end=icon]>.line\_\_end_&]:[--icon-button-size:var(--end-control)] [.rail-actions>&]:bg-[var(--row-rest-bg)] [.rail-actions>&:not(:focus-visible)]:shadow-[var(--row-rest-shadow)] [.rail-actions>&]:text-muted hover:not-aria-[disabled=true]:not-aria-[busy=true]:[.rail-actions>&]:bg-[var(--row-hover-bg)] hover:not-aria-[disabled=true]:not-aria-[busy=true]:[.rail-actions>&]:text-ink-soft`;

const BUTTON_CLASS = String.raw`arden-button [--hang-ink:0] inline-flex items-center justify-center gap-[var(--button-gap,var(--space-2))] py-0 whitespace-nowrap transition-[background,color,transform] duration-fast ease-out active:not-aria-[disabled=true]:not-aria-[busy=true]:scale-[var(--press-scale)] aria-[disabled=true]:cursor-default aria-[busy=true]:relative aria-[busy=true]:not-disabled:text-muted disabled:cursor-not-allowed disabled:transform-none aria-[busy=true]:disabled:cursor-wait focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)] [.line\_\_end_&]:shrink [.line\_\_end_&]:overflow-hidden [&>:not(svg,.arden-button\_\_icon)]:[.line\_\_end_&]:min-w-0 [&>:not(svg,.arden-button\_\_icon)]:[.line\_\_end_&]:truncate`;

const BUTTON_IN_LINE_END_CLASS = String.raw`[.line\_\_end_&]:justify-start [.line\_\_end_&]:min-w-0`;

const UNBOXED_TEXT_ROLES: ReadonlySet<ButtonPropsTextRole> = new Set([
  "metadata",
  "inline",
  "link",
  "name"
]);

function buttonInlinePadding({
  size,
  variant,
  textRole,
  hasLeading,
  hasTrailing
}: {
  size: ButtonSize;
  variant: Exclude<ButtonVariant, "bare">;
  textRole: ButtonPropsTextRole | undefined;
  hasLeading: boolean;
  hasTrailing: boolean;
}): string | false {
  if (textRole && UNBOXED_TEXT_ROLES.has(textRole)) return false;
  if (variant === "outline") return false;
  if (textRole === "toolbar" && hasLeading) {
    return "px-2 [--hang-start:calc(var(--space-2)+var(--control-glyph-bearing))] [--hang-end:var(--space-2)] [--button-gap:var(--space-1)] flex-none text-[length:var(--text-metadata)] @max-[46rem]:px-0 @max-[46rem]:w-[var(--control-size-sm)] @max-[46rem]:[--button-gap:0]";
  }
  if (textRole === "add" && hasLeading) {
    return size === "xs"
      ? "ps-0 pe-1.5 [--hang-start:var(--control-glyph-bearing)] [--hang-end:var(--space-1-5)] [--button-gap:var(--space-1)] font-normal"
      : "px-2 [--hang-start:calc(var(--space-2)+var(--control-glyph-bearing))] [--hang-end:var(--space-2)] [--button-gap:var(--space-1-5)]";
  }
  let startPad = BUTTON_PAD_START[size];
  if (hasLeading && !hasTrailing) {
    if (size === "2xs" || size === "xs") {
      startPad = "ps-1.5 [--hang-start:calc(var(--space-1-5)+var(--control-glyph-bearing))]";
    } else if (size === "sm") {
      startPad = "ps-[0.4375rem] [--hang-start:calc(0.4375rem+var(--control-glyph-bearing))]";
    } else {
      startPad = "ps-2.5 [--hang-start:calc(var(--space-2-5)+var(--control-glyph-bearing))]";
    }
  }
  let endPad = BUTTON_PAD_END[size];
  if (hasTrailing && !hasLeading) {
    if (size === "2xs" || size === "xs") {
      endPad = "pe-1.5 [--hang-end:calc(var(--space-1-5)+var(--control-glyph-bearing))]";
    } else if (size === "sm") {
      endPad = "pe-[0.4375rem] [--hang-end:calc(0.4375rem+var(--control-glyph-bearing))]";
    } else {
      endPad = "pe-2.5 [--hang-end:calc(var(--space-2-5)+var(--control-glyph-bearing))]";
    }
  }
  return clsx(startPad, endPad);
}

function buttonColorClass({
  variant,
  tone,
  textRole
}: {
  variant: Exclude<ButtonVariant, "bare">;
  tone: ButtonTone | undefined;
  textRole: ButtonPropsTextRole | undefined;
}): string {
  if (tone === "accent") return "text-accent-strong";
  if (tone === "danger") {
    return "text-bad hover:not-aria-[disabled=true]:not-aria-[busy=true]:text-bad hover:not-aria-[disabled=true]:not-aria-[busy=true]:bg-[var(--danger-line)]";
  }
  if (textRole && BUTTON_TEXT_ROLE_COLOR[textRole]) return BUTTON_TEXT_ROLE_COLOR[textRole];
  return BUTTON_VARIANT_TEXT[variant];
}

function buttonIcon(icon: ButtonIcon | undefined): ReactNode {
  if (icon === undefined) return null;
  return typeof icon === "function" ? (
    createElement(icon, { size: BUTTON_ICON_PX, className: "arden-button__icon shrink-0" })
  ) : (
    <span className="arden-button__icon inline-flex shrink-0">{icon}</span>
  );
}

export function BareButton(props: Omit<ButtonProps, "variant">): React.JSX.Element {
  return <Button variant="bare" {...props} />;
}

export function Button({
  ref: outerRef,
  variant = "secondary",
  tone,
  size: sizeProp,
  animateLabelWidth = true,
  textRole,
  leadingIcon: Leading,
  trailingIcon: Trailing,
  active = false,
  steady = false,
  push = false,
  iconOnly = false,
  iconTone = "muted",
  iconFootprint,
  shape = "square",
  danger = false,
  busy = false,
  tooltip,
  shortcut,
  showShortcut = false,
  disabledReason,
  title,
  tooltipSide,
  tooltipDisabled = false,
  tooltipOpen = false,
  type,
  className,
  children,
  onClick,
  ...rest
}: ButtonProps): React.JSX.Element {
  const bare = variant === "bare";
  const unboxedText = textRole !== undefined && UNBOXED_TEXT_ROLES.has(textRole);
  const widthRef = useLabelWidth<HTMLButtonElement>(animateLabelWidth && !bare && !unboxedText);
  const [cutRef, whole] = useTruncatedWithin<HTMLButtonElement>(
    typeof children === "string" ? children : ""
  );
  const setRef = useMergedRef(widthRef, cutRef);
  useImperativeHandle(outerRef, () => widthRef.current as HTMLButtonElement, [widthRef]);
  const size = sizeProp ?? (iconOnly ? "sm" : "md");
  const unavailable = disabledReason !== undefined;
  const accessibleName = rest["aria-label"] ?? (typeof title === "string" ? title : undefined);
  const hint = unavailable
    ? disabledReason
    : (tooltip ?? (iconOnly ? (title ?? accessibleName) : title));
  const keysShown = showShortcut && shortcut !== undefined && !iconOnly;
  const tipped = hint !== undefined || (shortcut !== undefined && !keysShown);
  const cut = !iconOnly && !tipped && whole !== null;
  const pressed = active || undefined;
  const content =
    textRole === "toolbar" ? (
      <span className="arden-button__toolbar-label @max-[46rem]:hidden">{children}</span>
    ) : (
      children
    );
  if (bare) {
    const plain = (
      <button
        ref={widthRef}
        type={type ?? "button"}
        className={className}
        data-push={push || undefined}
        onClick={onClick}
        {...rest}
      >
        {children}
      </button>
    );
    return title === undefined ? plain : <Tooltip label={title}>{plain}</Tooltip>;
  }
  const press: ButtonHTMLAttributes<HTMLButtonElement>["onClick"] = (event) => {
    if (busy || unavailable) {
      event.preventDefault();
      return;
    }
    onClick?.(event);
  };
  const button = iconOnly ? (
    <button
      ref={widthRef}
      type={type ?? "button"}
      aria-label={accessibleName}
      aria-pressed={active || undefined}
      aria-busy={busy || undefined}
      aria-disabled={unavailable || undefined}
      aria-keyshortcuts={ariaShortcut(shortcut)}
      data-icon-button=""
      data-active={active ? "true" : undefined}
      data-size={size}
      data-tone={iconTone}
      data-shape={shape}
      data-icon-footprint={iconFootprint}
      data-hit={
        iconFootprint === "inline" || iconFootprint === "row" || size === "2xs" ? "24" : undefined
      }
      data-danger={danger ? "true" : undefined}
      data-push={push || undefined}
      className={clsx(
        ICON_BUTTON_CLASS,
        shape === "circle" ? "rounded-circle" : !iconFootprint && ICON_SIZE_RADIUS[size],
        iconFootprint
          ? clsx(
              ICON_FOOTPRINT_CLASS[iconFootprint],
              iconFootprint === "padded" && shape !== "circle" && ICON_SIZE_RADIUS[size]
            )
          : clsx(ICON_SIZE_CLASS[size], "w-[var(--icon-button-size)] h-[var(--icon-button-size)]"),
        ICON_TONE_CLASS[iconTone],
        "data-[active=true]:text-ink data-[active=true]:bg-[var(--state-selected-bg)] data-[danger=true]:hover:not-aria-[disabled=true]:not-aria-[busy=true]:text-bad data-[danger=true]:data-[active=true]:text-bad data-[danger=true]:data-[active=true]:bg-[var(--danger-bg)]",
        className
      )}
      onClick={press}
      {...rest}
    >
      {busy ? <Spinner size={ICON.SM} delay={false} /> : children}
    </button>
  ) : (
    <button
      ref={setRef}
      type={type ?? "button"}
      data-text-role={textRole}
      data-variant={variant}
      data-surface={variant === "primary" ? "inverse" : undefined}
      data-tone={tone}
      data-size={size}
      data-active={pressed}
      data-steady={steady || undefined}
      data-push={push || undefined}
      data-leading={Leading ? "true" : undefined}
      data-trailing={Trailing ? "true" : undefined}
      aria-busy={busy || undefined}
      aria-disabled={unavailable || undefined}
      aria-keyshortcuts={ariaShortcut(shortcut)}
      className={clsx(
        BUTTON_CLASS,
        BUTTON_SIZE_RADIUS[size],
        steady !== "compact" && BUTTON_IN_LINE_END_CLASS,
        !(textRole && UNBOXED_TEXT_ROLES.has(textRole)) && [
          BUTTON_SIZE_HEIGHT[size],
          BUTTON_VARIANT_SURFACE[variant]
        ],
        !(
          (textRole && UNBOXED_TEXT_ROLES.has(textRole)) ||
          variant === "outline" ||
          (textRole === "toolbar" && Boolean(Leading))
        ) && "text-[length:var(--text-label)]",
        !(
          (textRole && UNBOXED_TEXT_ROLES.has(textRole)) ||
          (textRole === "add" && Boolean(Leading) && size === "xs")
        ) && "font-medium",
        buttonInlinePadding({
          size,
          variant,
          textRole,
          hasLeading: Boolean(Leading),
          hasTrailing: Boolean(Trailing)
        }),
        textRole && BUTTON_TEXT_ROLE_CLASS[textRole],
        steady === true && "min-w-29.25 tabular-nums",
        steady === "compact" && "min-w-18",
        buttonColorClass({ variant, tone, textRole }),
        "data-[active=true]:text-ink data-[active=true]:bg-[var(--state-selected-bg)] data-[tone=accent]:data-[active=true]:text-accent-strong data-[tone=accent]:data-[active=true]:bg-accent-soft data-[tone=accent]:data-[active=true]:shadow-[var(--shadow-2),inset_0_0_0_1px_color-mix(in_oklab,var(--accent)_50%,transparent)]",
        className
      )}
      onClick={press}
      {...rest}
    >
      {buttonIcon(Leading)}
      {busy ? (
        <>
          <span className="opacity-0">{children}</span>
          <span className="absolute inset-0 grid place-items-center">
            <Spinner size={ICON.SM} delay={false} />
          </span>
        </>
      ) : (
        content
      )}
      {keysShown && <Kbd keys={shortcut} className="arden-button__keys" />}
      {buttonIcon(Trailing)}
    </button>
  );
  return iconOnly && !tipped ? (
    button
  ) : (
    <Tooltip
      label={cut ? whole : hint}
      shortcut={keysShown ? undefined : shortcut}
      side={tooltipSide}
      disabled={tooltipDisabled || (!tipped && !cut)}
      forceOpen={tooltipOpen}
    >
      {button}
    </Tooltip>
  );
}
