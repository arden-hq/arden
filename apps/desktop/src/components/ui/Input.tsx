import { useRef, useState, type InputHTMLAttributes, type Ref, type ReactNode } from "react";
import clsx from "clsx";
import { View, ViewOff, X } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { FieldGroup } from "@/components/ui/FieldGroup";
import { useFocusWhen } from "@/lib/react/useFocusWhen";

interface InputBaseProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size" | "width"> {
  ref?: Ref<HTMLInputElement>;
  width?: "narrow";
  label?: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
}

type InputProps = InputBaseProps & (InputField | SentenceInput | ContainedInput);

const PASSWORD_INPUT_TYPE = "password";

type CompactSize = "sm" | "md";

interface InputField {
  appearance?: "field";
  size?: InputSize;
  slotStart?: ReactNode;
  slotEnd?: ReactNode;
  clearable?: boolean;
  onClear?: () => void;
  clearLabel?: string;
  showSaved?: () => Promise<string | undefined>;
}

interface ContainedInput {
  appearance: "contained";
  size?: CompactSize;
  slotStart?: never;
  slotEnd?: never;
  clearable?: never;
  onClear?: never;
  clearLabel?: never;
  showSaved?: never;
}

interface SentenceInput {
  appearance: "sentence-number" | "sentence-time";
  size?: CompactSize;
  slotStart?: never;
  slotEnd?: never;
  clearable?: never;
  onClear?: never;
  clearLabel?: never;
  showSaved?: never;
}

export function Input({
  ref,
  label,
  help,
  error,
  size = "md",
  appearance = "field",
  width,
  slotStart,
  slotEnd,
  clearable = false,
  onClear,
  clearLabel = "Clear",
  showSaved,
  id,
  className,
  "aria-describedby": describedBy,
  ...rest
}: InputProps): React.JSX.Element {
  const [revealed, setRevealed] = useState(false);
  const [saved, setSaved] = useState<string>();
  const [asking, setAsking] = useState(false);
  const shellRef = useRef<HTMLDivElement>(null);
  const revealable = rest.type === PASSWORD_INPUT_TYPE && appearance === "field";
  const shelled =
    size === "command" || slotStart != null || slotEnd != null || clearable || revealable;
  const hasValue = typeof rest.value === "string" ? rest.value !== "" : false;
  const showClear = clearable && hasValue && onClear !== undefined;
  const savedShown = !hasValue && saved !== undefined;
  const shown = revealed || savedShown;
  useFocusWhen(savedShown, () => {
    const input = shellRef.current?.querySelector("input");
    input?.focus();
    input?.select();
  });
  const toggleEye = async () => {
    if (savedShown) return setSaved(undefined);
    if (hasValue || showSaved === undefined) return setRevealed(!revealed);
    setAsking(true);
    const value = await showSaved().catch(() => undefined);
    setAsking(false);
    setSaved(value);
  };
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
            data-width={width}
            {...rest}
            {...(revealable ? { type: shown ? "text" : PASSWORD_INPUT_TYPE } : {})}
            {...(savedShown ? { value: saved } : {})}
            {...(savedShown || asking ? { readOnly: true } : {})}
          />
        );
        return shelled ? (
          <div
            ref={shellRef}
            className={clsx("arden-field-shell min-w-0", className)}
            data-size={size}
            data-appearance={appearance}
            data-start={slotStart != null ? "" : undefined}
          >
            {slotStart}
            {input}
            {(slotEnd != null || showClear || revealable) && (
              <span className="justify-self-end inline-flex items-center gap-1 ms-1 text-muted [font:var(--type-meta-strong)] tabular-nums whitespace-nowrap">
                {slotEnd != null && <span>{slotEnd}</span>}
                {showClear && (
                  <button
                    type="button"
                    onClick={onClear}
                    aria-label={clearLabel}
                    className="size-[var(--icon-size)] grid place-items-center rounded-tag text-inherit hover:text-ink hover:bg-[var(--state-hover-bg)]"
                  >
                    <X size={ICON.MD} />
                  </button>
                )}
                {revealable && (
                  <button
                    type="button"
                    onClick={() => void toggleEye()}
                    aria-label={shown ? "Hide password" : "Show password"}
                    aria-pressed={shown}
                    disabled={rest.disabled === true || asking}
                    tabIndex={rest.tabIndex}
                    className="size-[var(--icon-size)] grid place-items-center rounded-tag text-inherit hover:text-ink hover:bg-[var(--state-hover-bg)]"
                  >
                    {shown ? <ViewOff size={ICON.MD} /> : <View size={ICON.MD} />}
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

export type InputSize = "command" | "compact" | "sm" | "md";
export type InputAppearance = "field" | "sentence-number" | "sentence-time" | "contained";
