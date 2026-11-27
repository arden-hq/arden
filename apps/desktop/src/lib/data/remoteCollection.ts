import { useInitialRead } from "@/lib/data/useInitialRead";
import { useCallback } from "react";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { create, type StoreApi, type UseBoundStore } from "zustand";
import { moduleState } from "@/lib/data/moduleState";
import { whenServerBootChanges } from "@/lib/data/serverBoot";
import { userErrorText } from "@/lib/format/userErrorText";
import { waitForServiceReady, serviceNotReady } from "@/lib/desktop/serviceLifecycle";
import { LOAD_PHASE } from "@/lib/data/loadView";

const TRAILING_READ_STALE = "stale";
type TrailingReadResult = void | typeof TRAILING_READ_STALE;

class TrailingReads<K> {
  private readonly inflight = new Map<K, { done: Promise<void>; again: boolean }>();
  constructor(private readonly read: (key: K) => Promise<TrailingReadResult>) {}
  refresh(key: K): Promise<void> {
    const running = this.inflight.get(key);
    if (running) {
      running.again = true;
      return running.done;
    }
    const entry = { done: Promise.resolve(), again: false };
    entry.done = (async () => {
      let stale = false;
      try {
        stale = (await this.read(key)) === TRAILING_READ_STALE;
      } finally {
        if (this.inflight.get(key) === entry) this.inflight.delete(key);
      }
      if (stale || entry.again) await this.refresh(key);
    })();
    this.inflight.set(key, entry);
    return entry.done;
  }
}

export type RemotePhase =
  | typeof LOAD_PHASE.loading
  | typeof LOAD_PHASE.ready
  | typeof LOAD_PHASE.error;
export interface RemoteEntry<V> {
  readonly value: V;
  readonly phase: RemotePhase;
  readonly error?: string;
}
export interface RemoteRead<V> {
  readonly entry: RemoteEntry<V> | null;
  readonly initialRead: boolean;
}
interface RemoteCollectionState<V> {
  readonly entries: ReadonlyMap<string, RemoteEntry<V>>;
}

export interface RemoteCollectionSpec<R, V> {
  readonly name: string;
  readonly keyOf: (request: R) => string;
  readonly read: (request: R) => Promise<V>;
  readonly initial: V;
  readonly refreshing: RemoteCollectionSpecRefreshing;
  readonly onReady?: (value: V) => void;
  readonly share?: (held: V, landed: V) => V;
}

type RemoteCollectionSpecRefreshing = "loading" | "held";

export interface RemoteCollection<R, V> {
  readonly useStore: UseBoundStore<StoreApi<RemoteCollectionState<V>>>;
  get(id: string): RemoteEntry<V> | undefined;
  refresh(request: R): Promise<void>;
  resync(requests?: readonly R[]): Promise<boolean>;
  land(request: R, next: (held: RemoteEntry<V> | undefined) => RemoteEntry<V> | undefined): void;
  useEntry(request: R | null, stale?: (held: RemoteEntry<V>) => boolean): RemoteEntry<V> | null;
  useVisitEntry(request: R | null): RemoteRead<V>;
}

export function createRemoteCollection<R, V>(
  spec: RemoteCollectionSpec<R, V>
): RemoteCollection<R, V> {
  const useStore = create<RemoteCollectionState<V>>(() => ({ entries: new Map() }));
  const index = moduleState(
    () => ({
      requests: new Map<string, R>(),
      receipts: new Map<string, number>(),
      controller: new AbortController()
    }),
    (owner) => {
      owner.controller.abort();
      useStore.setState(useStore.getInitialState(), true);
    }
  );

  const get = (id: string): RemoteEntry<V> | undefined => useStore.getState().entries.get(id);
  const put = (id: string, entry: RemoteEntry<V>): void => {
    useStore.setState((state) => ({ entries: new Map(state.entries).set(id, entry) }));
  };

  const reads = moduleState(
    () =>
      new TrailingReads<string>(async (id): Promise<TrailingReadResult> => {
        const owner = index();
        const request = owner.requests.get(id);
        if (request === undefined) return;
        const before = get(id);
        if (!before) put(id, { value: spec.initial, phase: "loading" });
        else if (spec.refreshing === "loading") put(id, { value: before.value, phase: "loading" });
        const fence = owner.receipts.get(id) ?? 0;
        while (!owner.controller.signal.aborted) {
          try {
            const landed = await spec.read(request);
            owner.controller.signal.throwIfAborted();
            if ((owner.receipts.get(id) ?? 0) !== fence) return TRAILING_READ_STALE;
            const held = get(id);
            const value = held && spec.share ? spec.share(held.value, landed) : landed;
            spec.onReady?.(value);
            put(id, { value, phase: "ready" });
            return;
          } catch (cause) {
            owner.controller.signal.throwIfAborted();
            if ((owner.receipts.get(id) ?? 0) !== fence) return TRAILING_READ_STALE;
            if (serviceNotReady()) {
              try {
                await waitForServiceReady({ signal: owner.controller.signal });
                continue;
              } catch {
                owner.controller.signal.throwIfAborted();
              }
            }
            put(id, {
              value: get(id)?.value ?? spec.initial,
              phase: "error",
              error: userErrorText(cause)
            });
            return;
          }
        }
        owner.controller.signal.throwIfAborted();
      })
  );

  const requestRead = (request: R): Promise<void> => {
    const id = spec.keyOf(request);
    index().requests.set(id, request);
    return reads().refresh(id);
  };

  const refresh = (request: R): Promise<void> => {
    const owner = index();
    return requestRead(request).catch((cause: unknown) => {
      if (!owner.controller.signal.aborted) throw cause;
    });
  };

  const heldRequests = (): R[] =>
    [...useStore.getState().entries.keys()].flatMap((id) => {
      const request = index().requests.get(id);
      return request === undefined ? [] : [request];
    });

  const resync = async (held: readonly R[] = heldRequests()): Promise<boolean> => {
    await Promise.all(held.map(refresh));
    return held.every((request) => get(spec.keyOf(request))?.phase === LOAD_PHASE.ready);
  };
  whenServerBootChanges(() => void resync());

  function useRead(
    request: R | null,
    visit: boolean,
    stale?: (held: RemoteEntry<V>) => boolean
  ): RemoteRead<V> {
    const key = request === null ? null : spec.keyOf(request);
    const entry = useStore((state) => (key === null ? undefined : state.entries.get(key)));
    const readVisit = useCallback(
      () => (request === null ? Promise.resolve() : requestRead(request)),
      [request]
    );
    const initialRead = useInitialRead(key, visit ? readVisit : undefined);
    useAsyncWork(() => {
      if (request === null) return;
      const held = get(spec.keyOf(request));
      if (!visit && (!held || (stale?.(held) ?? false))) void refresh(request);
    }, [request, stale, visit]);
    return { entry: entry ?? null, initialRead };
  }

  return {
    useStore,
    get,
    refresh,
    resync,
    land(request, next) {
      const id = spec.keyOf(request);
      const { requests, receipts } = index();
      requests.set(id, request);
      receipts.set(id, (receipts.get(id) ?? 0) + 1);
      const entry = next(get(id));
      if (entry !== undefined) put(id, entry);
    },
    useEntry: (request, stale) => useRead(request, false, stale).entry,
    useVisitEntry: (request) => useRead(request, true)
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
