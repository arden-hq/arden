import type { ReactNode, Ref, TextareaHTMLAttributes } from "react";
import clsx from "clsx";
import { FieldGroup } from "@/components/ui/FieldGroup";

interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  ref?: Ref<HTMLTextAreaElement>;
  appearance?: "boxed" | "inline" | "plain";
  label?: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
}

export function Textarea({
  ref,
  appearance = "boxed",
  label,
  help,
  error,
  id,
  className,
  "aria-describedby": describedBy,
  ...rest
}: TextareaProps): React.JSX.Element {
  return (
    <FieldGroup
      kind="textarea"
      id={id}
      describedBy={describedBy}
      label={label}
      help={help}
      error={error}
    >
      {(binding) => (
        <textarea
          ref={ref}
          {...binding}
          data-appearance={appearance}
          className={clsx(
            appearance === "plain"
              ? "arden-field text-ink resize-none focus-visible:shadow-[var(--focus-ring-inset)] disabled:cursor-not-allowed"
              : "arden-field [--hang-start:calc(var(--field-pad-inline)+var(--field-border-inset))] [--hang-end:calc(var(--field-pad-inline)+var(--field-border-inset))] [--hang-ink:0] w-full px-[var(--field-pad-inline)] border-[length:var(--field-border-inset)] border-solid border-[color:var(--field-ring)] text-ink resize-none transition-[border-color,box-shadow,background] duration-panel ease-out hover:border-[color:var(--field-ring-hover)] focus-visible:border-[color:var(--field-ring-focus)] focus-visible:shadow-[var(--field-halo)] aria-[invalid=true]:border-[color:var(--field-ring-invalid)] disabled:cursor-not-allowed",
            appearance === "inline" &&
              "[--field-pad-inline:var(--field-inline-pad-inline)] [--field-border-inset:0px] [--field-halo:var(--focus-ring-inset)] min-h-0 rounded-control bg-transparent py-1 [font-size:inherit] [line-height:inherit] hover:bg-[var(--state-hover-bg)] focus-visible:bg-[var(--inline-edit-fill)]",
            appearance === "boxed" &&
              "min-h-[var(--control-size-md)] py-2.5 rounded-control bg-[var(--field-bg)] shadow-[var(--field-shadow)] text-[length:var(--text-label)] leading-[var(--leading-body)] hover:bg-[var(--field-hover-bg)]",
            className
          )}
          {...rest}
        />
      )}
    </FieldGroup>
  );
}
