import type { ReactNode, Ref, TextareaHTMLAttributes } from "react";
import clsx from "clsx";
import { FieldGroup } from "@/components/ui/FieldGroup";

interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  ref?: Ref<HTMLTextAreaElement>;
  appearance?: "boxed" | "inline";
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
          className={clsx("arden-field", className)}
          {...rest}
        />
      )}
    </FieldGroup>
  );
}
