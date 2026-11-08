import type { InputHTMLAttributes, Ref, ReactNode } from "react";
import clsx from "clsx";
import { X } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { FieldGroup } from "@/components/ui/FieldGroup";

interface InputBaseProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  ref?: Ref<HTMLInputElement>;
  label?: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
}

type InputProps = InputBaseProps & (InputField | SentenceInput | ContainedInput);

interface InputField {
  appearance?: "field";
  size?: "sm" | "md" | "compact" | "command";
  slotStart?: ReactNode;
  slotEnd?: ReactNode;
  clearable?: boolean;
  onClear?: () => void;
  clearLabel?: string;
}

interface ContainedInput {
  appearance: "contained";
  size?: "sm" | "md";
  slotStart?: never;
  slotEnd?: never;
  clearable?: never;
  onClear?: never;
  clearLabel?: never;
}

interface SentenceInput {
  appearance: "sentence-number" | "sentence-time";
  size?: "sm" | "md";
  slotStart?: never;
  slotEnd?: never;
  clearable?: never;
  onClear?: never;
  clearLabel?: never;
}

export function Input({
  ref,
  label,
  help,
  error,
  size = "md",
  appearance = "field",
  slotStart,
  slotEnd,
  clearable = false,
  onClear,
  clearLabel = "Clear",
  id,
  className,
  "aria-describedby": describedBy,
  ...rest
}: InputProps) {
  const shelled = size === "command" || slotStart != null || slotEnd != null || clearable;
  const hasValue = typeof rest.value === "string" ? rest.value !== "" : false;
  const showClear = clearable && hasValue && onClear !== undefined;
  return (
    <FieldGroup
      kind="input"
      id={id}
      describedBy={describedBy}
      label={label}
      help={help}
      error={error}
      size={size}
      appearance={appearance}
    >
      {(binding) => {
        const input = (
          <input
            ref={ref}
            {...binding}
            className={shelled ? "arden-field-input" : clsx("arden-field", className)}
            data-size={shelled ? undefined : size}
            data-appearance={appearance}
            {...rest}
          />
        );
        return shelled ? (
          <div
            className={clsx("arden-field-shell min-w-0", className)}
            data-size={size}
            data-appearance={appearance}
            data-start={slotStart != null ? "" : undefined}
          >
            {slotStart}
            {input}
            {(slotEnd != null || showClear) && (
              <span className="arden-field-trailing">
                {slotEnd != null && <span>{slotEnd}</span>}
                {showClear && (
                  <button
                    type="button"
                    onClick={onClear}
                    aria-label={clearLabel}
                    className="arden-field-clear"
                  >
                    <X size={ICON.MD} />
                  </button>
                )}
              </span>
            )}
          </div>
        ) : (
          input
        );
      }}
    </FieldGroup>
  );
}
