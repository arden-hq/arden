import "@/components/layout/hit-reach.css";
import type { Ref } from "react";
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
    <button
      ref={ref}
      type="button"
      role="switch"
      data-hit="24"
      data-hit-reach="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      aria-labelledby={labelledBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={clsx("switch-control", checked && "switch-control-on", className)}
    >
      <span aria-hidden className="switch-control-knob" />
    </button>
  );
}
