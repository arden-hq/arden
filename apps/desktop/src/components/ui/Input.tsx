import {
  useEffect,
  useRef,
  useState,
  type InputHTMLAttributes,
  type Ref,
  type ReactNode
} from "react";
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
  /**
   * For a password field that stands for a saved secret: while the field is empty, the eye asks
   * for the saved one (the main process asks for Touch ID) and shows it here, selected and read-only,
   * until the eye is pressed again. Nothing can be typed while it is asked for or shown. Undefined when it was not given.
   */
  showSaved?: () => Promise<string | undefined>;
}

interface ContainedInput {
  appearance: "contained";
  size?: "sm" | "md";
  slotStart?: never;
  slotEnd?: never;
  clearable?: never;
  onClear?: never;
  clearLabel?: never;
  showSaved?: never;
}

interface SentenceInput {
  appearance: "sentence-number" | "sentence-time";
  size?: "sm" | "md";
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
}: InputProps) {
  const [revealed, setRevealed] = useState(false);
  // The saved secret the owner asked to see (`showSaved`); held only while it is on screen.
  const [saved, setSaved] = useState<string>();
  const [asking, setAsking] = useState(false);
  const shellRef = useRef<HTMLDivElement>(null);
  // Every password field has the eye: it shows and hides what was typed into this field. It can
  // show a saved secret only where the field's owner passes `showSaved`.
  const revealable = rest.type === "password" && appearance === "field";
  const shelled =
    size === "command" || slotStart != null || slotEnd != null || clearable || revealable;
  const hasValue = typeof rest.value === "string" ? rest.value !== "" : false;
  const showClear = clearable && hasValue && onClear !== undefined;
  const savedShown = !hasValue && saved !== undefined;
  const shown = revealed || savedShown;
  useEffect(() => {
    if (!savedShown) return;
    // Focused and selected, so Copy takes it at once.
    const input = shellRef.current?.querySelector("input");
    input?.focus();
    input?.select();
  }, [savedShown]);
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
            {...rest}
            {...(revealable ? { type: shown ? "text" : "password" } : {})}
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
                    onClick={() => void toggleEye()}
                    aria-label={shown ? "Hide password" : "Show password"}
                    aria-pressed={shown}
                    disabled={rest.disabled === true || asking}
                    tabIndex={rest.tabIndex}
                    className="arden-field-action"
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
