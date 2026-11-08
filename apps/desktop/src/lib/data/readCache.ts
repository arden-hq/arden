import { moduleState } from "@/lib/data/moduleState";

export interface ReadCache<V> {
  get(): V | undefined;
  set(value: V): void;
}

export function createReadCache<V>(): ReadCache<V> {
  const slot = moduleState<{ last: V | undefined }>(() => ({ last: undefined }));
  return {
    get: () => slot().last,
    set: (value) => {
      slot().last = value;
    }
  };
}
