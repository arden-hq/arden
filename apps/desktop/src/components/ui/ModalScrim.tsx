import { createPortal } from "react-dom";
import { motion, useReducedMotionConfig } from "motion/react";
import {
  dismissTopSharedScrimOverlay,
  useSharedScrimOpen,
  useSharedScrimTone
} from "@/lib/dom/overlayStack";
import { EASE_OUT, MOTION } from "@/lib/motion/tokens";
import { useClientRender } from "@/hooks/useClientRender";

export function ModalScrim(): React.ReactPortal | null {
  const open = useSharedScrimOpen();
  const tone = useSharedScrimTone();
  const reducedMotion = useReducedMotionConfig() ?? false;
  const client = useClientRender();

  if (!client) return null;
  return createPortal(
    <motion.div
      data-shared-modal-scrim
      data-overlay-state={open ? "open" : "closed"}
      aria-hidden="true"
      data-tone={tone}
      className="modal-scrim"
      initial={false}
      animate={{ opacity: open ? 1 : 0 }}
      transition={{
        duration: reducedMotion ? MOTION.reduced : MOTION.base,
        ease: EASE_OUT
      }}
      style={{ pointerEvents: open ? "auto" : "none" }}
      onClick={open ? dismissTopSharedScrimOverlay : undefined}
    />,
    document.body
  );
}
