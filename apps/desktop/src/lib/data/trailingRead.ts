export class TrailingReads<K> {
  private readonly inflight = new Map<K, { done: Promise<void>; again: boolean }>();

  constructor(private readonly read: (key: K) => Promise<void | "stale">) {}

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
        stale = (await this.read(key)) === "stale";
      } finally {
        if (this.inflight.get(key) === entry) this.inflight.delete(key);
      }
      if (stale || entry.again) await this.refresh(key);
    })();
    this.inflight.set(key, entry);
    return entry.done;
  }
}
