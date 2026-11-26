import { useOncePerFrame } from "@/lib/react/useFrames";
import { useState } from "react";
import { useMirror } from "@/lib/react/useMirror";

/** Keeps the last open peek value after it becomes null, until the surface reports its exit
 *  finished, so the exit animation has content. `onExited` goes to the surface. */
export function useRetainedPeek<T>(value: T | null): {
  readonly shown: T | null;
  readonly onExited: () => void;
} {
  const [retained, setRetained] = useState(value);
  const exitFrame = useOncePerFrame(() => setRetained(null));
  useMirror(
    value,
    (opened) => {
      if (!opened) return;
      exitFrame.cancel();
      setRetained(opened);
    },
    { restartOn: [exitFrame] }
  );
  const onExited = exitFrame.request;
  return { shown: value ?? retained, onExited };
}
