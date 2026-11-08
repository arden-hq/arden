import {
  motion,
  type HTMLMotionProps,
  type TargetAndTransition,
  type Transition
} from "motion/react";
import type { ComponentType } from "react";
import { usePresenceRise, type PresenceRiseProps as RisePose } from "@/lib/motion/presence";

const RISE_ELEMENTS = {
  div: motion.div,
  form: motion.form,
  section: motion.section,
  button: motion.button,
  li: motion.li
} as const;

type RiseTag = keyof typeof RISE_ELEMENTS;

type RiseOptions<T extends RiseTag> = {
  as?: T;
  from?: TargetAndTransition;
  to?: TargetAndTransition;
  enter?: Transition;
};

export type PresenceRiseProps<T extends RiseTag> = Omit<HTMLMotionProps<T>, keyof RisePose> &
  RiseOptions<T>;

export function PresenceRise<T extends RiseTag = "div">({
  as,
  from,
  to,
  enter,
  ...props
}: PresenceRiseProps<T>): React.JSX.Element {
  const pose = usePresenceRise({ from, to, enter });
  const Element = RISE_ELEMENTS[as ?? "div"] as unknown as ComponentType<
    Omit<PresenceRiseProps<T>, keyof RiseOptions<T>> & RisePose
  >;
  return <Element {...props} {...pose} />;
}
