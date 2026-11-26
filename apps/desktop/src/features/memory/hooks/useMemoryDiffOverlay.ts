import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useTimeout } from "@/lib/react/useTimeout";
import type { PageEditEvent } from "@/features/memory/lib/notebookTypes";

export function useMemoryDiffOverlay({
  mutationPending
}: {
  mutationPending: () => boolean | undefined;
}): {
  diffEvent: PageEditEvent | null;
  diffClosing: boolean;
  setDiffClosing: Dispatch<SetStateAction<boolean>>;
  openDiff: (event: PageEditEvent, trigger: HTMLElement, clearRestoreError: () => void) => void;
  finishDiffExit: (clearRestoreError: () => void) => void;
} {
  const [diffEvent, setDiffEvent] = useState<PageEditEvent | null>(null);
  const [diffClosing, setDiffClosing] = useState(false);
  const diffReturnFocus = useRef<HTMLElement | null>(null);
  useTimeout(
    () => {
      const returnFocus = diffReturnFocus.current;
      diffReturnFocus.current = null;
      if (returnFocus?.isConnected && !returnFocus.closest("[inert]"))
        returnFocus.focus({ preventScroll: true });
    },
    diffEvent ? null : 0
  );
  const openDiff = useCallback(
    (event: PageEditEvent, trigger: HTMLElement, clearRestoreError: () => void) => {
      if (mutationPending()) return;
      if (!diffEvent) diffReturnFocus.current = trigger;
      setDiffClosing(false);
      clearRestoreError();
      setDiffEvent(event);
    },
    [diffEvent, mutationPending]
  );
  const finishDiffExit = useCallback((clearRestoreError: () => void) => {
    setDiffEvent(null);
    setDiffClosing(false);
    clearRestoreError();
  }, []);
  return { diffEvent, diffClosing, setDiffClosing, openDiff, finishDiffExit };
}
