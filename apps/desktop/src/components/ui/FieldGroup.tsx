import clsx from "clsx";
import { useId, useState, type ReactElement, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import { InlineError } from "@/components/ui/InlineError";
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
import type { InputAppearance, InputSize } from "@/components/ui/Input";

interface FieldBinding {
  readonly id: string;
  readonly "aria-describedby": string | undefined;
  readonly "aria-invalid": true | undefined;
}

type FieldGroupProps = {
  readonly id?: string | undefined;
  readonly describedBy?: string | undefined;
  readonly label?: ReactNode;
  readonly help?: ReactNode;
  readonly error?: ReactNode;
  readonly children: (binding: FieldBinding) => ReactElement;
} & (
  | {
      readonly kind: "input";
      readonly size: InputSize;
      readonly appearance: InputAppearance;
    }
  | { readonly kind: "textarea" }
);

export function FieldGroup(props: FieldGroupProps): ReactElement {
  const reducedMotion = useReducedMotionConfig();
  const autoId = useId();
  const fieldId = props.id ?? autoId;
  const animated = props.kind === "input";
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
      className={clsx(
        "arden-field-group grid gap-1.5",
        props.kind === "input" &&
          (props.appearance === "sentence-number" || props.appearance === "sentence-time") &&
          "[--field-pad-inline:0px]"
      )}
      data-hangs=""
      data-size={props.kind === "input" ? props.size : undefined}
      data-appearance={props.kind === "input" ? props.appearance : undefined}
    >
      {props.label && (
        <label
          htmlFor={fieldId}
          className="text-fixed-label leading-[calc(1.25/0.875)] font-medium tracking-[var(--tracking-title)] text-ink-soft"
        >
          {props.label}
        </label>
      )}
      {props.help && !props.error && (
        <span
          id={helpId}
          className="arden-field-help text-fixed-metadata leading-[var(--leading-body)] text-muted"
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
