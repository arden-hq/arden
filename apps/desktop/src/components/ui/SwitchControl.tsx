import type { Ref } from "react";
import { Switch } from "@base-ui/react/switch";
import clsx from "clsx";

interface SwitchControlProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean | undefined;
  className?: string | undefined;
  "aria-label"?: string | undefined;
  "aria-labelledby"?: string | undefined;
  ref?: Ref<HTMLButtonElement> | undefined;
}

export function SwitchControl({
  checked,
  onChange,
  disabled = false,
  className,
  "aria-label": ariaLabel,
  "aria-labelledby": labelledBy,
  ref
}: SwitchControlProps): React.JSX.Element {
  return (
    <Switch.Root
      ref={ref}
      nativeButton
      render={<button type="button" />}
      checked={checked}
      disabled={disabled}
      onCheckedChange={onChange}
      data-hit="24"
      aria-label={ariaLabel}
      aria-labelledby={labelledBy}
      className={clsx(
        "switch-control [--hit-inset-block:-0.25rem] [--hit-inset-inline:-0.1875rem] relative inline-flex items-center shrink-0 p-0 w-8 h-4.5 border-0 rounded-control [[data-corners=square]_&]:rounded-tag cursor-default disabled:cursor-not-allowed appearance-none transition-colors duration-fast ease-out focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)]",
        checked
          ? "switch-control-on bg-accent shadow-none"
          : "bg-[var(--switch-track)] shadow-[var(--switch-track-shadow)]",
        className
      )}
    >
      <Switch.Thumb
        aria-hidden
        className={clsx(
          "switch-control-knob absolute z-[var(--z-raised)] top-0.5 left-0.5 size-3.5 rounded-control [[data-corners=square]_&]:rounded-mark shadow-[var(--switch-thumb-shadow)] pointer-events-none transition-transform duration-fast ease-out",
          checked ? "bg-[var(--on-accent)] translate-x-3.5" : "bg-[var(--switch-thumb)]"
        )}
      />
    </Switch.Root>
  );
}
