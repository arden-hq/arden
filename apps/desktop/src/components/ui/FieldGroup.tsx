import { useId, useState, type ReactElement, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import { InlineError } from "@/components/ui/InlineError";
import "@/components/layout/field-controls.css";
import { useExitDeadline } from "@/lib/motion/presence";
import {
  RISE_IN,
  RISE_SETTLED,
  DISSOLVE_OUT,
  REDUCED_SETTLED,
  EXIT_FAST,
  ROUTE_FADE_TRANSITION,
  MOTION
} from "@/lib/motion/tokens";
import type { InputAppearance, InputSize } from "@/components/ui/InputValues";

interface FieldBinding {
  readonly id: string;
  readonly "aria-describedby": string | undefined;
  readonly "aria-invalid": true | undefined;
}

const FIELD_GROUP_KIND = { input: "input", textarea: "textarea" } as const;

type FieldGroupProps = {
  readonly id?: string | undefined;
  readonly describedBy?: string | undefined;
  readonly label?: ReactNode;
  readonly help?: ReactNode;
  readonly error?: ReactNode;
  readonly children: (binding: FieldBinding) => ReactElement;
} & (
  | {
      readonly kind: typeof FIELD_GROUP_KIND.input;
      readonly size: InputSize;
      readonly appearance: InputAppearance;
    }
  | { readonly kind: typeof FIELD_GROUP_KIND.textarea }
);

export function FieldGroup(props: FieldGroupProps): ReactElement {
  const reducedMotion = useReducedMotionConfig();
  const autoId = useId();
  const fieldId = props.id ?? autoId;
  const animated = props.kind === FIELD_GROUP_KIND.input;
  const [errorSlot, setErrorSlot] = useState(false);
  if (animated && props.error && !errorSlot) setErrorSlot(true);
  const exit = useExitDeadline(Boolean(props.error), !props.error, EXIT_FAST.duration, () =>
    setErrorSlot(false)
  );
  const helpId = props.help ? `${fieldId}-${animated ? "help" : "msg"}` : undefined;
  const errorId = `${fieldId}-${animated ? "error" : "msg"}`;
  const messageId = props.error ? errorId : helpId;
  const field = props.children({
    id: fieldId,
    "aria-describedby": [props.describedBy, messageId].filter(Boolean).join(" ") || undefined,
    "aria-invalid": props.error ? true : undefined
  });

  if (!props.label && !props.help && !props.error && !(animated && errorSlot)) return field;

  const error = props.error && (
    <InlineError id={errorId} {...(animated ? {} : { className: "arden-field-error" })}>
      {props.error}
    </InlineError>
  );
  return (
    <div
      className="arden-field-group"
      data-size={props.kind === FIELD_GROUP_KIND.input ? props.size : undefined}
      data-appearance={props.kind === FIELD_GROUP_KIND.input ? props.appearance : undefined}
    >
      {props.label && (
        <label
          htmlFor={fieldId}
          className="text-sm font-medium tracking-[var(--tracking-title)] text-ink-soft"
        >
          {props.label}
        </label>
      )}
      {props.help && !props.error && (
        <span
          id={helpId}
          className="arden-field-help text-xs leading-[var(--leading-body)] text-muted"
        >
          {props.help}
        </span>
      )}
      {field}
      {animated ? (
        <AnimatePresence initial={false} key={exit.generation} onExitComplete={exit.onExitComplete}>
          {error && (
            <motion.div
              key="error"
              className="arden-field-error"
              initial={reducedMotion ? { opacity: 0 } : RISE_IN}
              animate={reducedMotion ? REDUCED_SETTLED : RISE_SETTLED}
              exit={
                reducedMotion
                  ? { opacity: 0, transition: { duration: MOTION.reduced } }
                  : { ...DISSOLVE_OUT, transition: EXIT_FAST }
              }
              transition={reducedMotion ? { duration: MOTION.reduced } : ROUTE_FADE_TRANSITION}
            >
              {error}
            </motion.div>
          )}
        </AnimatePresence>
      ) : (
        error
      )}
    </div>
  );
}
