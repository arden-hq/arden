import { useAfterFrames } from "@/lib/react/useFrames";
import { isWindowPresented, subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { useState, useSyncExternalStore } from "react";
import { useReducedMotionConfig } from "motion/react";

const PACE_FLOOR_CHARS_PER_FRAME = 24;
const PACE_CATCH_UP_SHARE = 1 / 4;

function paceStep(backlog: number): number {
  if (backlog <= 0) return 0;
  return Math.min(
    backlog,
    Math.max(PACE_FLOOR_CHARS_PER_FRAME, Math.ceil(backlog * PACE_CATCH_UP_SHARE))
  );
}

export function usePacedText(content: string, active: boolean): string {
  const reduced = useReducedMotionConfig() ?? false;
  const presented = useSyncExternalStore(subscribeWindowPresentation, isWindowPresented);
  const pacing = active && !reduced && presented;
  const [shown, setShown] = useState(content);
  const caught = !pacing || !content.startsWith(shown);
  if (caught && shown !== content) setShown(content);
  const behind = !caught && shown.length < content.length;
  useAfterFrames(
    () =>
      setShown((current) =>
        content.startsWith(current)
          ? content.slice(0, current.length + paceStep(content.length - current.length))
          : current
      ),
    behind ? 1 : null,
    { restartOn: [shown] }
  );
  return caught ? content : shown;
}
