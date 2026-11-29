import { useCallback, useRef, useState } from "react";
import { useSubscription } from "@/lib/react/useSubscription";
import { userErrorText } from "@/lib/format/userErrorText";
import { whenVisible } from "@/lib/dom/visiblePoll";
import { LOAD_PHASE } from "@/lib/data/loadView";

export type PolledRead<T> =
  | { readonly kind: typeof LOAD_PHASE.loading }
  | { readonly kind: typeof LOAD_PHASE.failed; readonly message: string }
  | { readonly kind: typeof LOAD_PHASE.ready; readonly value: T };

export function usePolledRead<T>({
  read,
  running,
  everyMs
}: {
  read: () => Promise<T>;
  running: (value: T) => boolean;
  everyMs: number | ((value: T, movingMs: number) => number);
}): {
  readonly state: PolledRead<T>;
  readonly retry: () => void;
  readonly apply: (change: () => Promise<T>) => Promise<void>;
} {
  const [state, setState] = useState<PolledRead<T>>({ kind: "loading" });
  const [asked, setAsked] = useState(0);
  const movingSince = useRef<number | undefined>(undefined);
  const moving = state.kind === LOAD_PHASE.ready && running(state.value);

  useSubscription(() => {
    let live = true;
    let cancelNext: (() => void) | undefined;
    const delay = (value: T): number =>
      typeof everyMs === "number"
        ? everyMs
        : everyMs(value, Date.now() - (movingSince.current ?? Date.now()));
    const ask = (): void => {
      void read().then(
        (value) => {
          if (!live) return;
          setState({ kind: "ready", value });
          if (running(value)) {
            movingSince.current = movingSince.current ?? Date.now();
            cancelNext = whenVisible(ask, delay(value));
          } else movingSince.current = undefined;
        },
        (error: unknown) => {
          if (live) setState({ kind: "failed", message: userErrorText(error) });
        }
      );
    };
    if (moving && state.kind === LOAD_PHASE.ready)
      cancelNext = whenVisible(ask, delay(state.value));
    else ask();
    return () => {
      live = false;
      cancelNext?.();
    };
  }, [asked, moving, everyMs]);

  const apply = useCallback(async (change: () => Promise<T>) => {
    const value = await change();
    setState({ kind: "ready", value });
  }, []);

  return { state, retry: () => setAsked((n) => n + 1), apply };
}
