import { motion, useReducedMotionConfig } from "motion/react";
import { composerSectionMotion } from "@/features/chat/lib/composerMotion";
import { InlineError } from "@/components/ui/InlineError";

export function ComposerStatusLine({
  text,
  alert
}: {
  text: string;
  alert: boolean;
}): React.JSX.Element {
  const reducedMotion = useReducedMotionConfig();
  return (
    <motion.div className="composer-status" {...composerSectionMotion(reducedMotion)}>
      <InlineError key={alert ? "alert" : "status"} tone={alert ? "bad" : "muted"}>
        {text}
      </InlineError>
    </motion.div>
  );
}
