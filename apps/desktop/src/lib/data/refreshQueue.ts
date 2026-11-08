import { moduleState } from "@/lib/data/moduleState";

const busy = moduleState(
  () => new Set<RefreshQueue<unknown>>(),
  (queues) => {
    for (const queue of queues) queue.forget();
  }
);

export class RefreshQueue<Key> {
  private readonly pending = new Map<Key, { promise: Promise<void>; dirty: boolean }>();

  read(key: Key, load: () => Promise<void>): Promise<void> {
    const current = this.pending.get(key);
    if (current) return current.promise;
    const entry = { promise: Promise.resolve(), dirty: false };
    entry.promise = Promise.resolve()
      .then(async () => {
        let failure: { error: unknown } | undefined;
        do {
          entry.dirty = false;
          try {
            await load();
            failure = undefined;
          } catch (error) {
            failure = { error };
          }
        } while (entry.dirty);
        if (failure) throw failure.error;
      })
      .finally(() => {
        if (this.pending.get(key) !== entry) return;
        this.pending.delete(key);
        if (this.pending.size === 0) busy().delete(this);
      });
    this.pending.set(key, entry);
    busy().add(this);
    return entry.promise;
  }

  invalidate(key: Key, load: () => Promise<void>): Promise<void> {
    const current = this.pending.get(key);
    if (current) current.dirty = true;
    return this.read(key, load);
  }

  forget(): void {
    this.pending.clear();
  }
}
