import { useShallow } from "zustand/react/shallow";
import { createRemoteCollection, type RemoteEntry } from "@/lib/data/remoteCollection";
import { LOAD_PHASE } from "@/lib/data/loadView";

type RemoteValueEntry<V> = RemoteEntry<V | null>;

export interface RemoteValueSpec<V> {
  readonly name: string;
  readonly read: () => Promise<V>;
  readonly share?: (held: V, landed: V) => V;
}

export interface RemoteValue<V> {
  useValue(): V | null;
  useEntry(): RemoteValueEntry<V>;
  useStatus(): Pick<RemoteValueEntry<V>, "phase" | "error">;
  get(): V | null;
  refresh(): Promise<void>;
  read(): Promise<void>;
  set(value: V): void;
  clear(): void;
}

const KEY = "value";
const NOT_LOADED: RemoteValueEntry<never> = { value: null, phase: "loading" };

export function createRemoteValue<V>(spec: RemoteValueSpec<V>): RemoteValue<V> {
  const { share } = spec;
  const collection = createRemoteCollection<string, V | null>({
    name: spec.name,
    keyOf: () => KEY,
    read: () => spec.read(),
    initial: null,
    refreshing: "held",
    ...(share === undefined
      ? {}
      : {
          share: (held: V | null, landed: V | null) =>
            held === null || landed === null ? landed : share(held, landed)
        })
  });
  const entry = (): RemoteValueEntry<V> => collection.get(KEY) ?? NOT_LOADED;
  return {
    useValue: () => collection.useStore((state) => state.entries.get(KEY)?.value ?? null),
    useEntry: () => collection.useStore((state) => state.entries.get(KEY) ?? NOT_LOADED),
    useStatus: () =>
      collection.useStore(
        useShallow((state) => {
          const { phase, error } = state.entries.get(KEY) ?? NOT_LOADED;
          return error === undefined ? { phase } : { phase, error };
        })
      ),
    get: () => entry().value,
    refresh: () => collection.refresh(KEY),
    async read() {
      await collection.refresh(KEY);
      const { phase, error } = entry();
      if (phase !== LOAD_PHASE.ready) throw new Error(error ?? "Arden isn’t ready yet. Try again.");
    },
    set(value) {
      const held = entry().value;
      const next = share && held !== null ? share(held, value) : value;
      collection.land(KEY, () => ({ value: next, phase: "ready" }));
    },
    clear() {
      collection.land(KEY, () => undefined);
      collection.useStore.setState((state) => {
        const entries = new Map(state.entries);
        entries.delete(KEY);
        return { entries };
      });
    }
  };
}
