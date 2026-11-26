import { ICON } from "@/lib/theme/icons";
import { useRef, useState, type ReactNode, type RefObject } from "react";
import { Trash2, type ArdenIcon } from "@/components/icons";
import { Spinner } from "@/components/ui/Spinner";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { Button } from "@/components/ui/Button";
import { DynamicIconSwap } from "@/components/ui/IconSwap";

interface ConfirmChoice {
  label: string;
  onSelect: () => void;
  tone?: "danger";
  primary?: boolean;
}

interface ConfirmActionProps {
  label: string;
  description?: ReactNode;
  confirmLabel?: string | undefined;
  onConfirm?: (() => void) | undefined;
  choices?: ReadonlyArray<ConfirmChoice> | undefined;
  busy?: boolean;
  disabled?: boolean;
  onOpenChange?: (open: boolean) => void;
  open?: boolean;
  size?: "xs" | "sm" | "md";
  icon?: ArdenIcon;
  tone?: ConfirmActionPropsTone;
  className?: string;
  tabIndex?: number;
  children?: ReactNode;
  triggerVariant?: "quiet" | "secondary";
  triggerSize?: "sm" | "md";
  anchor?: RefObject<HTMLElement | null>;
}

const CONFIRM_ACTION_PROPS_TONE = { danger: "danger", neutral: "neutral" } as const;
type ConfirmActionPropsTone =
  (typeof CONFIRM_ACTION_PROPS_TONE)[keyof typeof CONFIRM_ACTION_PROPS_TONE];

const ICON_SIZE = {
  xs: { footprint: "inline", icon: ICON.XS },
  sm: { footprint: "row", icon: ICON.SM },
  md: { footprint: undefined, icon: ICON.MD }
} as const;

export function ConfirmAction({
  label,
  description,
  confirmLabel,
  onConfirm,
  choices,
  busy = false,
  disabled = false,
  onOpenChange,
  open: openProp,
  size = "sm",
  icon: Icon = Trash2,
  tone = "danger",
  className,
  tabIndex,
  children,
  triggerVariant = "quiet",
  triggerSize = "sm",
  anchor
}: ConfirmActionProps): React.JSX.Element {
  const [ownOpen, setOwnOpen] = useState(false);
  const open = openProp ?? ownOpen;
  const setOpen = (next: boolean) => {
    if (openProp === undefined) setOwnOpen(next);
    onOpenChange?.(next);
  };
  const trigger = useRef<HTMLButtonElement>(null);

  const close = () => setOpen(false);
  const answers: ReadonlyArray<ConfirmChoice> =
    choices ??
    (confirmLabel !== undefined && onConfirm !== undefined
      ? [
          {
            label: confirmLabel,
            onSelect: onConfirm,
            ...(tone === CONFIRM_ACTION_PROPS_TONE.danger ? { tone } : {})
          }
        ]
      : []);
  const toggle = () => {
    if (busy || disabled) return;
    setOpen(!open);
  };
  const sz = ICON_SIZE[size];
  const shared = {
    ref: trigger,
    disabled: busy || disabled,
    tabIndex,
    "aria-haspopup": "dialog" as const,
    "aria-expanded": open,
    onClick: toggle
  };

  const ownTrigger = anchor === undefined;
  return (
    <>
      {ownTrigger &&
        (children === undefined ? (
          <Button
            {...shared}
            iconOnly
            size="sm"
            iconFootprint={sz.footprint}
            danger={tone === CONFIRM_ACTION_PROPS_TONE.danger}
            active={open}
            aria-label={label}
            className={className}
          >
            <DynamicIconSwap swapKey={busy ? "busy" : "idle"}>
              {busy ? <Spinner size={sz.icon} delay={false} /> : <Icon size={sz.icon} />}
            </DynamicIconSwap>
          </Button>
        ) : (
          <Button
            {...shared}
            aria-label={label}
            size={triggerSize}
            variant={triggerVariant}
            tone={tone === CONFIRM_ACTION_PROPS_TONE.danger ? "danger" : undefined}
            active={open}
            className={className}
          >
            {children}
          </Button>
        ))}
      <AnchoredPopover
        open={open}
        onClose={close}
        anchor={anchor ?? trigger}
        align="end"
        variant="popover"
        role="dialog"
        ariaLabel={`${label}?`}
        size={choices === undefined ? "sm" : "md"}
      >
        <p className="text-sm font-medium text-ink text-pretty">{label}?</p>
        {description !== undefined && (
          <p className="mt-1 text-xs leading-[var(--leading-body)] text-muted text-pretty">
            {description}
          </p>
        )}
        <div className="mt-3 flex justify-end gap-2">
          <Button size="sm" variant="quiet" onClick={close}>
            Cancel
          </Button>
          {answers.map((answer) => (
            <Button
              key={answer.label}
              size="sm"
              variant={choices !== undefined && !answer.primary ? "secondary" : "primary"}
              tone={answer.tone}
              onClick={() => {
                setOpen(false);
                answer.onSelect();
              }}
            >
              {answer.label}
            </Button>
          ))}
        </div>
      </AnchoredPopover>
    </>
  );
}
