import type { Ref } from "react";
import { motion, useIsPresent, type HTMLMotionProps } from "motion/react";

export function PopoverPanel({
  ref,
  ...props
}: HTMLMotionProps<"div"> & { ref?: Ref<HTMLDivElement> }): React.JSX.Element {
  const present = useIsPresent();
  return (
    <motion.div
      {...props}
      ref={ref}
      inert={present ? props.inert : true}
      aria-hidden={present ? props["aria-hidden"] : true}
    />
  );
}
