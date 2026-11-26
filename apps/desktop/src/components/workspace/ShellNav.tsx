import { useSyncExternalStore } from "react";
import { shortcutCaps } from "@/lib/shell/shortcuts";
import { motion, useReducedMotionConfig } from "motion/react";
import { ArrowLeft02, ArrowRight02, House } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { goBack, goForward, navigateHome } from "@/actions/navigation";
import {
  getHistorySnapshot,
  readHistoryAvailability,
  subscribeToHistory
} from "@/lib/navigation/historyAvailability";
import { useStore } from "@/stores";
import { selectAtMainChat } from "@/stores/session-space";
import { ICON } from "@/lib/theme/icons";
import { DISTANCE, EASE_OUT, MOTION } from "@/lib/motion/tokens";
import { WORKSPACE_PANEL } from "@/stores/workspace";

function useHistoryAvailability() {
  return readHistoryAvailability(
    useSyncExternalStore(subscribeToHistory, getHistorySnapshot, getHistorySnapshot)
  );
}

export function ShellNav(): React.JSX.Element {
  const { canBack, canForward } = useHistoryAvailability();
  const atMain = useStore(
    (s) =>
      (s.workspace === null || s.workspace.panel === WORKSPACE_PANEL.settings) &&
      selectAtMainChat(s)
  );
  const reducedMotion = useReducedMotionConfig() ?? false;

  return (
    <motion.div
      className="shell-nav arden-icon-row"
      initial={reducedMotion ? { opacity: 0 } : { opacity: 0, x: -DISTANCE.subtle }}
      animate={{ opacity: 1, x: 0 }}
      exit={reducedMotion ? { opacity: 0 } : { opacity: 0, x: -DISTANCE.subtle }}
      transition={{ duration: reducedMotion ? MOTION.reduced : MOTION.snap, ease: EASE_OUT }}
    >
      <Button
        iconOnly
        size="2xs"
        shape="circle"
        className="shell-control"
        onClick={() => void goBack()}
        disabled={!canBack}
        aria-label="Back"
        title="Back"
        shortcut={shortcutCaps("historyBack")}
      >
        <ArrowLeft02 size={ICON.MD} />
      </Button>
      <Button
        iconOnly
        size="2xs"
        shape="circle"
        className="shell-control"
        onClick={() => void goForward()}
        disabled={!canForward}
        aria-label="Forward"
        title="Forward"
        shortcut={shortcutCaps("historyForward")}
      >
        <ArrowRight02 size={ICON.MD} />
      </Button>
      <Button
        iconOnly
        size="2xs"
        shape="circle"
        className="shell-control"
        onClick={() => void navigateHome()}
        disabled={atMain}
        aria-label="Main"
        title="Main"
        shortcut={shortcutCaps("goHome")}
      >
        <House size={ICON.MD} />
      </Button>
    </motion.div>
  );
}
