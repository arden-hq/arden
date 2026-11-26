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
import { Tooltip } from "@/components/ui/Tooltip";
import type { TooltipSide } from "@/components/ui/tooltipPlacement";
import { useLabelWidth } from "@/hooks/useLabelWidth";
import { useMergedRef } from "@/hooks/useMergedRef";
import { useTruncatedWithin } from "@/hooks/useTruncated";
import { ariaShortcut } from "@/lib/format/shortcut";
import { Kbd } from "@/components/ui/Kbd";
import { ICON } from "@/lib/theme/icons";

const BUTTON_VARIANT = {
  primary: "primary",
  secondary: "secondary",
  ghost: "ghost",
  quiet: "quiet",
  outline: "outline",
  danger: "danger",
  bare: "bare"
} as const;
type ButtonVariant = (typeof BUTTON_VARIANT)[keyof typeof BUTTON_VARIANT];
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

const BUTTON_PROPS_ICON_FOOTPRINT = { inline: "inline", row: "row", padded: "padded" } as const;
type ButtonPropsIconFootprint =
  (typeof BUTTON_PROPS_ICON_FOOTPRINT)[keyof typeof BUTTON_PROPS_ICON_FOOTPRINT];

const BUTTON_PROPS_TEXT_ROLE = {
  metadata: "metadata",
  inline: "inline",
  add: "add",
  toolbar: "toolbar",
  link: "link",
  name: "name"
} as const;
type ButtonPropsTextRole = (typeof BUTTON_PROPS_TEXT_ROLE)[keyof typeof BUTTON_PROPS_TEXT_ROLE];

const BUTTON_ICON_PX = ICON.MD;

function buttonIcon(icon: ButtonIcon | undefined): ReactNode {
  if (icon === undefined) return null;
  return typeof icon === "function" ? (
    createElement(icon, { size: BUTTON_ICON_PX, className: "arden-button__icon" })
  ) : (
    <span className="arden-button__icon">{icon}</span>
  );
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
  const bare = variant === BUTTON_VARIANT.bare;
  const widthRef = useLabelWidth<HTMLButtonElement>(animateLabelWidth && !bare);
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
    textRole === BUTTON_PROPS_TEXT_ROLE.toolbar ? (
      <span className="arden-button__toolbar-label">{children}</span>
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
      data-active={active ? "true" : undefined}
      data-size={size}
      data-tone={iconTone}
      data-shape={shape}
      data-icon-footprint={iconFootprint}
      data-hit={
        iconFootprint === BUTTON_PROPS_ICON_FOOTPRINT.inline ||
        iconFootprint === BUTTON_PROPS_ICON_FOOTPRINT.row
          ? "24"
          : undefined
      }
      data-danger={danger ? "true" : undefined}
      data-push={push || undefined}
      className={clsx("arden-icon-button", className)}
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
      data-surface={variant === BUTTON_VARIANT.primary ? "inverse" : undefined}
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
      className={clsx("arden-button", className)}
      onClick={press}
      {...rest}
    >
      {buttonIcon(Leading)}
      {busy ? (
        <>
          <span className="arden-button__label">{children}</span>
          <span className="arden-button__spinner">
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
