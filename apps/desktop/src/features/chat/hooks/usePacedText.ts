import { isWindowPresented, subscribeWindowPresentation } from "@/lib/dom/windowPresentation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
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
  const shownRef = useRef(content);
  const targetRef = useRef(content);
  const frameRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    targetRef.current = content;
    if (!pacing || !content.startsWith(shownRef.current)) {
      if (frameRef.current !== undefined) cancelAnimationFrame(frameRef.current);
      frameRef.current = undefined;
      shownRef.current = content;
      setShown(content);
      return;
    }
    if (content.length === shownRef.current.length || frameRef.current !== undefined) return;
    const step = () => {
      frameRef.current = undefined;
      const target = targetRef.current;
      const current = shownRef.current;
      if (!target.startsWith(current) || current.length >= target.length) return;
      const next = target.slice(0, current.length + paceStep(target.length - current.length));
      shownRef.current = next;
      setShown(next);
      if (next.length < target.length) frameRef.current = requestAnimationFrame(step);
    };
    frameRef.current = requestAnimationFrame(step);
  }, [content, pacing]);

  useEffect(
    () => () => {
      if (frameRef.current !== undefined) cancelAnimationFrame(frameRef.current);
      frameRef.current = undefined;
    },
    []
  );

  if (!pacing) return content;
  return content.startsWith(shown) ? shown : content;
}
