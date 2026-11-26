import type { Ref } from "react";
import { motion, useIsPresent, type HTMLMotionProps } from "motion/react";

export function PopoverPanel({
  ref,
  dialog = false,
  ...props
}: HTMLMotionProps<"div"> & { ref?: Ref<HTMLDivElement>; dialog?: boolean }): React.JSX.Element {
  const present = useIsPresent();
  return (
    <motion.div
      {...props}
      ref={ref}
      role={dialog ? "dialog" : props.role}
      aria-modal={dialog ? false : props["aria-modal"]}
      inert={present ? props.inert : true}
      aria-hidden={present ? props["aria-hidden"] : true}
    />
  );
}
