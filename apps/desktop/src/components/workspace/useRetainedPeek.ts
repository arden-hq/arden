import { useOncePerFrame } from "@/lib/react/useFrames";
import { useState } from "react";
import { useMirror } from "@/lib/react/useMirror";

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
