import { useCallback, useRef, useState } from "react";
import { useLatest } from "@/lib/react/useLatest";
import { useSubscription } from "@/lib/react/useSubscription";
import { attempt } from "@arden-hq/std/attempt";
import type { ReadCache } from "@/lib/data/readCache";
import { useServerBootGeneration } from "@/lib/data/serverBoot";
import { toError } from "@arden-hq/std/errors";

export interface CachedRead<V> {
  readonly value: V | undefined;
  readonly loading: boolean;
  readonly error: Error | null;
  readonly refresh: () => Promise<boolean>;
  readonly mutate: (update: (value: V | undefined) => V | undefined) => void;
}

export interface CachedReadOptions<V> {
  readonly cache?: ReadCache<V>;
  readonly epoch?: string | number | boolean;
}

export function useCachedRead<K extends string | number, V>(
  key: K | null,
  read: (key: K, signal: AbortSignal) => Promise<V>,
  { cache, epoch }: CachedReadOptions<V> = {}
): CachedRead<V> {
  const [state, setState] = useState<Omit<CachedRead<V>, "refresh" | "mutate">>(() => ({
    value: cache?.get(),
    loading: key !== null,
    error: null
  }));
  const latestRead = useLatest(read);
  const flight = useRef<AbortController | null>(null);

  const start = useCallback(
    (target: K): Promise<boolean> => {
      const begin = (): AbortController => {
        flight.current?.abort();
        const controller = new AbortController();
        flight.current = controller;
        setState((current) => (current.loading ? current : { ...current, loading: true }));
        return controller;
      };
      const land = async (controller: AbortController) => {
        const value = await latestRead.current(target, controller.signal);
        if (controller.signal.aborted) return false;
        cache?.set(value);
        setState({ value, loading: false, error: null });
        return true;
      };
      const controller = begin();
      return attempt(() => land(controller)).catch((cause: unknown) => {
        if (controller.signal.aborted) return false;
        const error = toError(cause);
        setState((current) => ({ ...current, loading: false, error }));
        return false;
      });
    },
    [cache, latestRead]
  );

  const boot = useServerBootGeneration();
  useSubscription(() => {
    if (key === null) return;
    const inFlight = flight;
    void start(key);
    return () => inFlight.current?.abort();
  }, [key, epoch, boot, start]);

  const refresh = useCallback(
    () => (key === null ? Promise.resolve(false) : start(key)),
    [key, start]
  );
  const mutate = useCallback((update: (value: V | undefined) => V | undefined) => {
    setState((current) => ({ ...current, value: update(current.value) }));
  }, []);
  return { ...state, refresh, mutate };
}
