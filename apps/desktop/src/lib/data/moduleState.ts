interface Holder {
  renew(): void;
}

const holders = new Set<Holder>();

export function moduleState<T>(create: () => T, release?: (value: T) => void): () => T {
  let value = create();
  holders.add({
    renew: () => {
      release?.(value);
      value = create();
    }
  });
  return () => value;
}
