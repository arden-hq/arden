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
      className={clsx("arden-checkbox", className)}
      checked={checked}
      disabled={disabled || readOnly}
      data-readonly={readOnly || undefined}
      readOnly={onChange === undefined}
      onChange={(event) => onChange?.(event.currentTarget.checked)}
    />
  );
}
