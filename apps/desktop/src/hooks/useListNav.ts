import { useCallback, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useMirror } from "@/lib/react/useMirror";
import { useLatest } from "@/lib/react/useLatest";
import { KEY } from "@/lib/dom/keys";

export function useListNav(
  length: number,
  onEnter: (index: number) => void,
  controlled?: { index: number; setIndex: (i: number) => void }
): {
  index: number;
  setIndex: (i: number) => void;
  onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => void;
} {
  const [internal, setInternal] = useState(0);
  const rawIndex = controlled ? controlled.index : internal;
  const setIndex = controlled ? controlled.setIndex : setInternal;
  const last = Math.max(0, length - 1);
  const index = Math.min(Math.max(rawIndex, 0), last);

  useMirror(
    index,
    (clamped) => {
      if (rawIndex !== clamped) setIndex(clamped);
    },
    { restartOn: [rawIndex, setIndex] }
  );

  const enterRef = useLatest(onEnter);

  const onKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLElement>) => {
      if (e.key === KEY.arrowDown) {
        e.preventDefault();
        setIndex(Math.min(index + 1, last));
        return;
      }
      if (e.key === KEY.arrowUp) {
        e.preventDefault();
        setIndex(Math.max(index - 1, 0));
        return;
      }
      if (e.key === KEY.enter) {
        e.preventDefault();
        enterRef.current(index);
      }
    },
    [enterRef, index, last, setIndex]
  );

  return { index, setIndex, onKeyDown };
}
