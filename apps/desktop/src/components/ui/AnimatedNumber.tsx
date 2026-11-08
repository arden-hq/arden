import type { ReactElement } from "react";
import { RollingNumber, type RollingNumberProps } from "@kitlangton/rolling-number/react";
import "@kitlangton/rolling-number/styles.css";
import { MOTION } from "@/lib/motion/tokens";

const NUMBER_FORMAT = {
  useGrouping: false,
  maximumFractionDigits: 20
} satisfies Intl.NumberFormatOptions;

export function AnimatedNumber(props: RollingNumberProps): ReactElement {
  return (
    <RollingNumber
      locales="en-US"
      format={NUMBER_FORMAT}
      duration={MOTION.sheet * 1000}
      {...props}
    />
  );
}
