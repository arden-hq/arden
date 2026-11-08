import { useCallback, useRef, useState } from "react";
import { attempt } from "@arden-hq/std/attempt";
import { useTimeoutFlag } from "@/hooks/useTimeoutFlag";
import { userErrorText } from "@/lib/format/userErrorText";

type Describe = (error: unknown) => string;

type MutationHandling =
  | Describe
  | {
      readonly describe?: Describe;
      readonly onError?: (message: string, cause: unknown) => void;
    };

export interface MutationState<K extends string = string> {
  busy: boolean;
  busyKey: K | undefined;
  isBusy: (key: K) => boolean;
  saved: boolean;
  error: string | null;
  run: (fn: () => Promise<void>, handling?: MutationHandling) => Promise<boolean>;
  runAs: (key: K, fn: () => Promise<void>, handling?: MutationHandling) => Promise<boolean>;
  fail: (message: string | null) => void;
  reset: () => void;
}

export const SAVED_HOLD_MS = 1500;

export function useMutationState<K extends string = string>(): MutationState<K> {
  const [active, setActive] = useState<ReadonlyArray<K | undefined>>([]);
  const inFlight = useRef<Array<K | undefined>>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, fireSaved] = useTimeoutFlag(SAVED_HOLD_MS);

  const start = useCallback(
    async (key: K | undefined, fn: () => Promise<void>, handling: MutationHandling | undefined) => {
      const describe =
        (typeof handling === "function" ? handling : handling?.describe) ?? userErrorText;
      const onError = typeof handling === "function" ? undefined : handling?.onError;
      inFlight.current.push(key);
      setActive([...inFlight.current]);
      setError(null);
      const ok = await attempt(() => fn())
        .then(
          () => true,
          (e: unknown) => {
            const message = describe(e);
            try {
              if (onError) onError(message, e);
              else setError(message);
            } catch {
              setError(message);
            }
            return false;
          }
        )
        .finally(() => {
          inFlight.current.splice(inFlight.current.indexOf(key), 1);
          setActive([...inFlight.current]);
        });
      if (ok && inFlight.current.length === 0) fireSaved();
      return ok;
    },
    [fireSaved]
  );

  const run = useCallback(
    (fn: () => Promise<void>, handling?: MutationHandling) => start(undefined, fn, handling),
    [start]
  );
  const runAs = useCallback(
    (key: K, fn: () => Promise<void>, handling?: MutationHandling) => start(key, fn, handling),
    [start]
  );
  const isBusy = useCallback((key: K) => active.includes(key), [active]);
  const fail = useCallback((message: string | null) => setError(message), []);
  const reset = useCallback(() => setError(null), []);

  return {
    busy: active.length > 0,
    busyKey: active.findLast((key) => key !== undefined),
    isBusy,
    saved,
    error,
    run,
    runAs,
    fail,
    reset
  };
}
