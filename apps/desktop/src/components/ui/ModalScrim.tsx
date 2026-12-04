import { createPortal } from "react-dom";
import { motion, useReducedMotionConfig } from "motion/react";
import { useRetainedPresence } from "@/components/workspace/useRetainedPresence";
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
  const duration = reducedMotion ? MOTION.reduced : MOTION.base;
  const present = useRetainedPresence(open, duration * 1_000);

  if (!client || !present) return null;
  return createPortal(
    <motion.div
      data-shared-modal-scrim
      data-overlay-state={open ? "open" : "closed"}
      aria-hidden="true"
      data-tone={tone}
      className={
        tone === "media"
          ? "fixed inset-0 z-[var(--z-scrim)] border-0 p-0 bg-[var(--modal-scrim-media-bg)] backdrop-blur-[var(--modal-scrim-blur)] data-[overlay-state=open]:[-webkit-app-region:no-drag]"
          : "fixed inset-0 z-[var(--z-scrim)] border-0 p-0 bg-[var(--modal-scrim-bg)] data-[overlay-state=open]:[-webkit-app-region:no-drag]"
      }
      initial={{ opacity: 0 }}
      animate={{ opacity: open ? 1 : 0 }}
      transition={{
        duration,
        ease: EASE_OUT
      }}
      style={{ pointerEvents: open ? "auto" : "none" }}
      onClick={open ? dismissTopSharedScrimOverlay : undefined}
    />,
    document.body
  );
}
