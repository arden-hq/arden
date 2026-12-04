import { useRef, useState, type ReactElement, type ReactNode, type RefObject } from "react";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import clsx from "clsx";
import { Kbd } from "@/components/ui/Kbd";
import { useOverlayFootprint } from "@/lib/dom/overlayFootprint";
import { MOTION } from "@/lib/motion/tokens";
import { useTimeout } from "@/lib/react/useTimeout";

export type TooltipSide = "top" | "bottom" | "left" | "right";
type TooltipAlign = "center" | "start" | "end";

const GAP = 6;
const SAFE_MARGIN = 8;
const OPEN_DELAY_MS = MOTION.tooltipDelay * 1_000;
const POPUP_CLASS =
  "arden-tooltip max-w-72 py-1.5 px-2 flex items-center gap-2 rounded-[var(--tooltip-radius)] text-[color:var(--tooltip-ink)] bg-[var(--tooltip-bg)] shadow-[var(--tooltip-shadow)] text-metadata pointer-events-none [&_.kbd:not([data-variant=text])]:text-current [&_.kbd:not([data-variant=text])]:bg-[color-mix(in_oklab,currentColor_18%,transparent)]";

interface TooltipProps {
  label: ReactNode;
  shortcut?: string | readonly string[] | undefined;
  children: ReactElement;
  side?: TooltipSide | undefined;
  align?: TooltipAlign | undefined;
  className?: string | undefined;
  disabled?: boolean | undefined;
  forceOpen?: boolean | undefined;
}

export function Tooltip({
  label,
  shortcut,
  children,
  side = "bottom",
  align = "center",
  className,
  disabled = false,
  forceOpen = false
}: TooltipProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const tipRef = useRef<HTMLDivElement>(null);
  const shown = (open || forceOpen) && !disabled;
  useOverlayFootprint(tipRef, shown);

  return (
    <BaseTooltip.Root
      open={shown}
      disabled={disabled}
      onOpenChange={(next) => {
        if (!forceOpen) setOpen(next);
      }}
    >
      <BaseTooltip.Trigger delay={OPEN_DELAY_MS} closeDelay={0} render={children} />
      {!disabled && (
        <BaseTooltip.Portal>
          <BaseTooltip.Positioner
            side={side}
            align={align}
            sideOffset={GAP}
            collisionPadding={SAFE_MARGIN}
            style={{ zIndex: "var(--z-tooltip)" }}
          >
            <BaseTooltip.Popup ref={tipRef} className={clsx(POPUP_CLASS, className)}>
              {label}
              {shortcut !== undefined && <Kbd keys={shortcut} />}
            </BaseTooltip.Popup>
          </BaseTooltip.Positioner>
        </BaseTooltip.Portal>
      )}
    </BaseTooltip.Root>
  );
}

interface AnchoredTooltipProps {
  anchor: RefObject<HTMLElement | null>;
  label: ReactNode;
  side?: TooltipSide | undefined;
  align?: TooltipAlign | undefined;
  className?: string | undefined;
  delay?: boolean | undefined;
  onClose?: (() => void) | undefined;
}

export function AnchoredTooltip({
  anchor,
  label,
  side = "bottom",
  align = "center",
  className,
  delay = true,
  onClose
}: AnchoredTooltipProps): React.JSX.Element | null {
  const [ready, setReady] = useState(!delay);
  const tipRef = useRef<HTMLDivElement>(null);
  useTimeout(() => setReady(true), ready ? null : OPEN_DELAY_MS);
  useOverlayFootprint(tipRef, ready);

  if (!ready) return null;
  return (
    <BaseTooltip.Root
      open
      onOpenChange={(next) => {
        if (!next) onClose?.();
      }}
    >
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner
          anchor={anchor}
          side={side}
          align={align}
          sideOffset={GAP}
          collisionPadding={SAFE_MARGIN}
          style={{ zIndex: "var(--z-tooltip)" }}
        >
          <BaseTooltip.Popup ref={tipRef} className={clsx(POPUP_CLASS, className)}>
            {label}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
