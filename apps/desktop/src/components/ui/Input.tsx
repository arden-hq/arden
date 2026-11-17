import { useState, type InputHTMLAttributes, type Ref, type ReactNode } from "react";
import clsx from "clsx";
import { View, ViewOff, X } from "@/components/icons";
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
  /** A password field with an eye at its end that shows and hides what was typed. It shows only
   *  the field's own value: a saved secret never comes back to the renderer to be shown. */
  revealable?: boolean;
}

interface ContainedInput {
  appearance: "contained";
  size?: "sm" | "md";
  slotStart?: never;
  slotEnd?: never;
  clearable?: never;
  onClear?: never;
  clearLabel?: never;
  revealable?: never;
}

interface SentenceInput {
  appearance: "sentence-number" | "sentence-time";
  size?: "sm" | "md";
  slotStart?: never;
  slotEnd?: never;
  clearable?: never;
  onClear?: never;
  clearLabel?: never;
  revealable?: never;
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
  revealable = false,
  id,
  className,
  "aria-describedby": describedBy,
  ...rest
}: InputProps) {
  const [revealed, setRevealed] = useState(false);
  const shelled =
    size === "command" || slotStart != null || slotEnd != null || clearable || revealable;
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
            {...(revealable ? { type: revealed ? "text" : "password" } : {})}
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
            {(slotEnd != null || showClear || revealable) && (
              <span className="arden-field-trailing">
                {slotEnd != null && <span>{slotEnd}</span>}
                {showClear && (
                  <button
                    type="button"
                    onClick={onClear}
                    aria-label={clearLabel}
                    className="arden-field-action"
                  >
                    <X size={ICON.MD} />
                  </button>
                )}
                {revealable && (
                  <button
                    type="button"
                    onClick={() => setRevealed(!revealed)}
                    aria-label={revealed ? "Hide password" : "Show password"}
                    aria-pressed={revealed}
                    disabled={rest.disabled}
                    tabIndex={rest.tabIndex}
                    className="arden-field-action"
                  >
                    {revealed ? <ViewOff size={ICON.MD} /> : <View size={ICON.MD} />}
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
