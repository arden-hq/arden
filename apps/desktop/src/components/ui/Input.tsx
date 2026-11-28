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

const FIELD_BASE =
  "arden-field [--hang-start:calc(var(--field-pad-inline)+var(--field-border-inset))] [--hang-end:calc(var(--field-pad-inline)+var(--field-border-inset))] [--hang-ink:0] min-h-[var(--control-size-md)] py-0 px-[var(--field-pad-inline)] border-[length:var(--field-border-inset)] border-solid border-[var(--field-ring)] rounded-control text-ink bg-[var(--card)] text-[length:var(--text-label)] transition-[border-color,box-shadow,background] duration-panel ease-out hover:border-[var(--field-ring-hover)] hover:bg-[var(--panel-strong)] focus-visible:border-[var(--field-ring-focus)] focus-visible:shadow-[var(--field-halo)] aria-[invalid=true]:border-[var(--field-ring-invalid)] disabled:cursor-not-allowed";

const FIELD_APPEARANCE_CLASS: Record<InputAppearance, string> = {
  field: "",
  contained:
    "[--hang-start:0px] [--hang-end:0px] min-w-0 min-h-[var(--control-size-xs)] p-0 border-0 rounded-none bg-transparent shadow-none text-inherit [font-size:inherit] [line-height:inherit] caret-[var(--accent)] hover:bg-transparent",
  "sentence-number":
    "[--field-pad-inline:0px] [--field-ring:transparent] [--field-ring-hover:transparent] w-10 min-h-[var(--control-size-xs)] h-[var(--control-size-xs)] text-ink bg-[var(--state-hover-bg)] hover:bg-[var(--state-selected-bg)] tabular-nums text-center",
  "sentence-time":
    "[--field-pad-inline:0px] [--field-ring:transparent] [--field-ring-hover:transparent] w-14 min-h-[var(--control-size-xs)] h-[var(--control-size-xs)] text-ink bg-[var(--state-hover-bg)] hover:bg-[var(--state-selected-bg)] tabular-nums text-center"
};

const SHELL_SIZE_CLASS: Record<InputSize, string> = {
  md: "",
  sm: "min-h-[var(--control-size-sm)]",
  compact: "min-h-8",
  command:
    "[--field-pad-inline:0px] [--field-border-inset:0px] min-h-8 grid-cols-[minmax(0,1fr)] p-0 border-0 rounded-none bg-transparent shadow-none hover:border-transparent hover:bg-transparent hover:shadow-none focus-within:border-transparent focus-within:bg-transparent focus-within:shadow-none"
};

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
  const revealable = rest.type === "password" && appearance === "field";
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
            className={
              shelled
                ? clsx(
                    "arden-field-input w-full min-w-0 h-full p-0 border-0 shadow-none rounded-none text-ink bg-transparent text-[length:var(--text-label)] focus-visible:border-0 focus-visible:shadow-none placeholder:text-[var(--placeholder)]",
                    size === "command" &&
                      "[font:var(--weight-heading)_var(--text-subsection)/1.2_var(--sans)]"
                  )
                : clsx(
                    FIELD_BASE,
                    size === "sm" && "min-h-[var(--control-size-sm)]",
                    FIELD_APPEARANCE_CLASS[appearance],
                    width === "narrow"
                      ? "w-21 text-right"
                      : (appearance === "field" || appearance === "contained") && "w-full",
                    className
                  )
            }
            data-size={shelled ? undefined : size}
            data-appearance={appearance}
            data-width={width}
            {...rest}
            {...(revealable ? { type: shown ? "text" : "password" } : {})}
            {...(savedShown ? { value: saved } : {})}
            {...(savedShown || asking ? { readOnly: true } : {})}
          />
        );
        return shelled ? (
          <div
            ref={shellRef}
            className={clsx(
              "arden-field-shell [--hang-end:calc(var(--field-pad-inline)+var(--field-border-inset))] [--hang-ink:0] w-full min-w-0 min-h-[var(--control-size-md)] grid items-center gap-2 py-0 px-[var(--field-pad-inline)] border-[length:var(--field-border-inset)] border-solid border-[var(--field-ring)] rounded-control text-muted bg-[var(--field-bg)] shadow-[var(--field-shadow)] transition-[border-color,box-shadow,background] duration-panel ease-out hover:border-[var(--field-ring-hover)] hover:bg-[var(--panel-strong)] focus-within:border-[var(--field-ring-focus)] focus-within:shadow-[var(--field-shadow),var(--field-halo)] has-[>.arden-field-input[aria-invalid=true]]:border-[var(--field-ring-invalid)] [&>svg]:size-[var(--icon-size)] [&>svg]:flex-none [&>.arden-field-glyph]:size-[var(--icon-size)] [&>.arden-field-glyph]:flex-none",
              slotStart != null
                ? "grid-cols-[var(--icon-size)_minmax(0,1fr)_auto] [--hang-start:calc(var(--field-pad-inline)+var(--field-border-inset)+var(--control-glyph-bearing))] [--field-text-inset-start:calc(var(--field-pad-inline)+var(--field-border-inset)+var(--icon-size)+var(--space-2))]"
                : "grid-cols-[minmax(0,1fr)_auto] [--hang-start:calc(var(--field-pad-inline)+var(--field-border-inset))] [--field-text-inset-start:calc(var(--field-pad-inline)+var(--field-border-inset))]",
              SHELL_SIZE_CLASS[size],
              className
            )}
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
