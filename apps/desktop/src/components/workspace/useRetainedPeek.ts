import { useEffect, useRef, useState } from "react";

/** Keeps the last open peek value after it becomes null, until the surface reports its exit
 *  finished, so the exit animation has content. `onExited` goes to the surface. */
export function useRetainedPeek<T>(value: T | null): {
  readonly shown: T | null;
  readonly onExited: () => void;
} {
  const [retained, setRetained] = useState(value);
  const exitFrame = useRef<number | null>(null);
  useEffect(() => {
    if (!value) return;
    if (exitFrame.current !== null) {
      cancelAnimationFrame(exitFrame.current);
      exitFrame.current = null;
    }
    // oxlint-disable-next-line react-hooks-js/set-state-in-effect -- cancels the exit frame in the same step; split, the frame could fire between them
    setRetained(value);
  }, [value]);
  useEffect(
    () => () => {
      if (exitFrame.current !== null) cancelAnimationFrame(exitFrame.current);
    },
    []
  );
  const onExited = () => {
    exitFrame.current = requestAnimationFrame(() => {
      exitFrame.current = null;
      setRetained(null);
    });
  };
  return { shown: value ?? retained, onExited };
}
