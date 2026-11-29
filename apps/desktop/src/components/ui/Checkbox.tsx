import type { InputHTMLAttributes, Ref } from "react";
import clsx from "clsx";

interface CheckboxProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "type" | "checked" | "onChange" | "readOnly"
> {
  ref?: Ref<HTMLInputElement>;
  checked: boolean;
  onChange?: (checked: boolean) => void;
  readOnly?: boolean;
}

export function Checkbox({
  ref,
  checked,
  onChange,
  readOnly = false,
  disabled,
  className,
  ...rest
}: CheckboxProps): React.JSX.Element {
  return (
    <input
      {...rest}
      ref={ref}
      type="checkbox"
      className={clsx(
        "flex-none size-[var(--checkbox-size)] my-0 grid place-items-center appearance-none cursor-default border-[length:var(--select-mark-ring)] border-solid border-[color:var(--control-edge)] rounded-mark bg-[var(--card)] transition-[background,border-color,transform] duration-[var(--motion-snap)] ease-[var(--smooth-out)] hover:not-disabled:border-ink-soft active:not-disabled:scale-[var(--press-scale)] disabled:cursor-default focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)] checked:border-[color:var(--accent-ink)] checked:bg-[var(--accent-ink)] checked:after:content-[''] checked:after:size-full checked:after:bg-[var(--paper)] checked:after:[mask:var(--tick-mask)_center/contain_no-repeat]",
        readOnly && "opacity-100",
        !readOnly && disabled && "opacity-[var(--opacity-disabled)]",
        className
      )}
      checked={checked}
      disabled={disabled || readOnly}
      data-readonly={readOnly || undefined}
      readOnly={onChange === undefined}
      onChange={(event) => onChange?.(event.currentTarget.checked)}
    />
  );
}
