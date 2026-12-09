import {
  QueryClient,
  hashKey,
  isCancelledError,
  useQuery,
  type QueryKey
} from "@tanstack/react-query";
import { create, type StoreApi, type UseBoundStore } from "zustand";
import { LOAD_PHASE, type RemoteEntry, type RemotePhase } from "@/lib/data/loadView";
import { moduleState } from "@/lib/data/moduleState";
import { serviceNotReady, waitForServiceReady } from "@/lib/desktop/serviceLifecycle";
import { userErrorText } from "@/lib/format/userErrorText";

export const queryClient: QueryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchInterval: false,
      staleTime: 0
    },
    mutations: {
      retry: false
    }
  }
});

export async function readWhenServiceReady<T>(
  read: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  const activeSignal = signal ?? new AbortController().signal;
  for (;;) {
    activeSignal.throwIfAborted();
    try {
      return await read(activeSignal);
    } catch (cause) {
      activeSignal.throwIfAborted();
      if (!serviceNotReady()) throw cause;
      await waitForServiceReady({ signal: activeSignal });
    }
  }
}

export interface LatestQueryOptions<T> {
  readonly invalidate?: boolean;
  readonly land?: (data: T) => void | Promise<void>;
}

interface LatestLoad {
  readonly turn: number;
  readonly settled: Promise<unknown>;
}

let loadTurn = 0;
const newestLoad = moduleState(() => new Map<string, LatestLoad>());

export function cancelQueryLoad(queryKey: QueryKey): Promise<void> {
  newestLoad().delete(hashKey(queryKey));
  return queryClient.cancelQueries({ queryKey });
}

export function fetchLatestQuery<T>(
  queryKey: QueryKey,
  queryFn: (context: { readonly signal: AbortSignal }) => Promise<T>,
  { invalidate = true, land }: LatestQueryOptions<T> = {}
): Promise<T> {
  const hash = hashKey(queryKey);
  const joined = newestLoad().get(hash);
  if (joined && !invalidate) return joined.settled as Promise<T>;
  const turn = ++loadTurn;
  if (invalidate) void queryClient.cancelQueries({ queryKey, exact: true }, { silent: true });
  const settled = (async (): Promise<T> => {
    try {
      for (;;) {
        try {
          const data = await queryClient.fetchQuery({ queryKey, queryFn, staleTime: 0 });
          if (newestLoad().get(hash)?.turn === turn) await land?.(data);
          return data;
        } catch (cause) {
          if (!isCancelledError(cause)) throw cause;
          const newer = newestLoad().get(hash);
          if (newer && newer.turn !== turn) return (await newer.settled) as T;
        }
      }
    } finally {
      if (newestLoad().get(hash)?.turn === turn) newestLoad().delete(hash);
    }
  })();
  newestLoad().set(hash, { turn, settled });
  return settled;
}

export function remoteEntryOf<V>(
  data: V | undefined,
  isError: boolean,
  error: unknown,
  isFetching: boolean
): RemoteEntry<V | null> {
  if (isError) {
    return { value: data ?? null, phase: LOAD_PHASE.error, error: userErrorText(error) };
  }
  if (isFetching || data === undefined) {
    return { value: data ?? null, phase: LOAD_PHASE.loading };
  }
  return { value: data, phase: LOAD_PHASE.ready };
}

export interface RemoteValueSpec<V> {
  readonly name: string;
  readonly read: () => Promise<V>;
  readonly share?: (held: V, landed: V) => V;
}

export interface RemoteValue<V> {
  useValue(): V | null;
  useEntry(): RemoteEntry<V | null>;
  useStatus(): { readonly phase: RemotePhase; readonly error?: string };
  get(): V | null;
  refresh(): Promise<void>;
  read(): Promise<void>;
  set(value: V): void;
  clear(): void;
}

export function createRemoteValue<V>(spec: RemoteValueSpec<V>): RemoteValue<V> {
  const queryKey = ["remote-value", spec.name] as const;
  queryClient.setQueryDefaults(queryKey, { gcTime: Infinity });
  const queryFn = async ({ signal }: { readonly signal: AbortSignal }): Promise<V> => {
    const landed = await readWhenServiceReady(() => spec.read(), signal);
    const held = queryClient.getQueryData<V>(queryKey);
    return spec.share && held !== undefined ? spec.share(held, landed) : landed;
  };
  const read = async (): Promise<void> => {
    await fetchLatestQuery(queryKey, queryFn);
  };
  return {
    useValue: () =>
      useQuery({ queryKey, queryFn, enabled: false, staleTime: Infinity }, queryClient).data ??
      null,
    useEntry: () => {
      const result = useQuery({ queryKey, queryFn, staleTime: Infinity }, queryClient);
      return remoteEntryOf(result.data, result.isError, result.error, result.isFetching);
    },
    useStatus: () => {
      const result = useQuery(
        { queryKey, queryFn, enabled: false, staleTime: Infinity },
        queryClient
      );
      if (result.isError) {
        return { phase: LOAD_PHASE.error, error: userErrorText(result.error) };
      }
      return {
        phase:
          result.isFetching || result.data === undefined ? LOAD_PHASE.loading : LOAD_PHASE.ready
      };
    },
    get: () => queryClient.getQueryData<V>(queryKey) ?? null,
    refresh: () => read().catch(() => undefined),
    read,
    set(value) {
      queryClient.setQueryData<V>(queryKey, (held) =>
        spec.share && held !== undefined ? spec.share(held, value) : value
      );
    },
    clear() {
      queryClient.removeQueries({ queryKey, exact: true });
    }
  };
}

export interface RemoteDecisions<D> {
  readonly useStore: UseBoundStore<StoreApi<{ readonly settling: ReadonlyMap<string, D> }>>;
  run<T>(id: string, decision: D, send: (clientId: string) => Promise<T>): Promise<T | null>;
}

export function createRemoteDecisions<D>(): RemoteDecisions<D> {
  const useStore = create<{ readonly settling: ReadonlyMap<string, D> }>(() => ({
    settling: new Map()
  }));
  const attempts = moduleState(
    () => new Map<string, { decision: D; clientId: string }>(),
    () => useStore.setState(useStore.getInitialState(), true)
  );
  return {
    useStore,
    async run(id, decision, send) {
      if (useStore.getState().settling.has(id)) return null;
      const prior = attempts().get(id);
      const clientId = prior?.decision === decision ? prior.clientId : crypto.randomUUID();
      attempts().set(id, { decision, clientId });
      useStore.setState((state) => ({ settling: new Map(state.settling).set(id, decision) }));
      try {
        const result = await send(clientId);
        attempts().delete(id);
        return result;
      } finally {
        useStore.setState((state) => {
          const settling = new Map(state.settling);
          settling.delete(id);
          return { settling };
        });
      }
    }
  };
}
