interface Resyncable {
  readonly load: () => Promise<void>;
}

const mounted = new Set<Resyncable>();

export function registerMountedWork(target: Resyncable): () => void {
  mounted.add(target);
  return () => {
    mounted.delete(target);
  };
}

export async function resyncMountedWorkCollections(): Promise<boolean> {
  const outcomes = await Promise.all(
    [...mounted].map((target) =>
      target.load().then(
        () => true,
        () => false
      )
    )
  );
  return outcomes.every(Boolean);
}
