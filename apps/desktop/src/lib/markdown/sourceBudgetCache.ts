export interface SourceBudgetCache<V> {
  get(key: string): V | undefined;
  set(key: string, value: V, size: number): void;
  readonly size: number;
  readonly charged: number;
}

export function createSourceBudgetCache<V>(budget: number): SourceBudgetCache<V> {
  const entries = new Map<string, { readonly value: V; readonly size: number }>();
  let charged = 0;
  const drop = (key: string): void => {
    const entry = entries.get(key);
    if (entry === undefined) return;
    entries.delete(key);
    charged -= entry.size;
  };
  return {
    get(key) {
      const entry = entries.get(key);
      if (entry === undefined) return undefined;
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },
    set(key, value, size) {
      drop(key);
      if (size > budget) return;
      entries.set(key, { value, size });
      charged += size;
      for (const oldest of entries.keys()) {
        if (charged <= budget) break;
        drop(oldest);
      }
    },
    get size() {
      return entries.size;
    },
    get charged() {
      return charged;
    }
  };
}
