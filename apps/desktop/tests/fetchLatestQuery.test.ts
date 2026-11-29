import { beforeEach, describe, expect, test } from "bun:test";
import { QueryObserver } from "@tanstack/react-query";
import { createRemoteValue, fetchLatestQuery, queryClient } from "@/lib/data/queryClient";

function gate<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  return { promise, resolve, reject };
}

const never = <T>(signal: AbortSignal) =>
  new Promise<T>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));

describe("fetchLatestQuery", () => {
  beforeEach(() => queryClient.clear());

  test("a superseded load resolves to the newest result", async () => {
    const newest = gate<string>();
    const first = fetchLatestQuery<string>(["k"], ({ signal }) => never(signal));
    const second = fetchLatestQuery(["k"], () => newest.promise);
    newest.resolve("fresh");
    expect(await first).toBe("fresh");
    expect(await second).toBe("fresh");
  });

  test("repeated supersessions settle every caller on the last result", async () => {
    const last = gate<number>();
    const calls = [
      fetchLatestQuery<number>(["k"], ({ signal }) => never(signal)),
      fetchLatestQuery<number>(["k"], ({ signal }) => never(signal)),
      fetchLatestQuery<number>(["k"], ({ signal }) => never(signal)),
      fetchLatestQuery(["k"], () => last.promise)
    ];
    last.resolve(4);
    expect(await Promise.all(calls)).toEqual([4, 4, 4, 4]);
  });

  test("keys do not supersede each other", async () => {
    const [a, b] = await Promise.all([
      fetchLatestQuery(["a"], async () => "a"),
      fetchLatestQuery(["b"], async () => "b")
    ]);
    expect([a, b]).toEqual(["a", "b"]);
  });

  test("a failing newest load rejects every caller with its error", async () => {
    const first = fetchLatestQuery<string>(["k"], ({ signal }) => never(signal));
    const second = fetchLatestQuery<string>(["k"], async () => {
      throw new Error("boom");
    });
    const settled = await Promise.allSettled([first, second]);
    expect(settled.map((each) => each.status === "rejected" && String(each.reason))).toEqual([
      "Error: boom",
      "Error: boom"
    ]);
  });

  test("only the newest caller lands its result, even when an older read ignores its cancel", async () => {
    const landed: string[] = [];
    const slow = gate<string>();
    const first = fetchLatestQuery(["k"], () => slow.promise, {
      land: (data) => {
        landed.push(`first:${data}`);
      }
    });
    const second = fetchLatestQuery(["k"], async () => "fresh", {
      land: (data) => {
        landed.push(`second:${data}`);
      }
    });
    expect(await second).toBe("fresh");
    slow.resolve("stale");
    expect(await first).toBe("fresh");
    await Promise.resolve();
    expect(landed).toEqual(["second:fresh"]);
    expect(queryClient.getQueryData(["k"])).toBe("fresh");
  });

  test("a joining caller leaves landing to the request it joined", async () => {
    const landed: string[] = [];
    const slow = gate<string>();
    const first = fetchLatestQuery(["k"], () => slow.promise, {
      invalidate: false,
      land: (data) => {
        landed.push(`first:${data}`);
      }
    });
    const second = fetchLatestQuery(["k"], async () => "unused", {
      invalidate: false,
      land: (data) => {
        landed.push(`second:${data}`);
      }
    });
    slow.resolve("joined");
    expect(await Promise.all([first, second])).toEqual(["joined", "joined"]);
    expect(landed).toEqual(["first:joined"]);
  });

  test("a superseded caller never reruns its own read", async () => {
    let staleReads = 0;
    const first = fetchLatestQuery<string>(["k"], ({ signal }) => {
      staleReads += 1;
      return never(signal);
    });
    const second = fetchLatestQuery(["k"], async () => "fresh");
    expect(await Promise.all([first, second])).toEqual(["fresh", "fresh"]);
    expect(staleReads).toBe(1);
  });

  test("a load settles only after its landing finishes", async () => {
    const order: string[] = [];
    await fetchLatestQuery(["k"], async () => 1, {
      land: async () => {
        await Promise.resolve();
        order.push("landed");
      }
    });
    order.push("settled");
    expect(order).toEqual(["landed", "settled"]);
  });

  test("a later load after settling runs fresh", async () => {
    expect(await fetchLatestQuery(["k"], async () => 1)).toBe(1);
    expect(await fetchLatestQuery(["k"], async () => 2)).toBe(2);
  });
});

describe("imperative load owner", () => {
  test("only queryClient.ts starts or cancels imperative query loads", async () => {
    const imperative = /\b(cancelQueries|fetchQuery|ensureQueryData|prefetchQuery|fetchInfiniteQuery)\b/;
    const offenders: string[] = [];
    for await (const file of new Bun.Glob("src/**/*.{ts,tsx}").scan(".")) {
      if (file === "src/lib/data/queryClient.ts") continue;
      if (imperative.test(await Bun.file(file).text())) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});

describe("external cancellation", () => {
  beforeEach(() => queryClient.clear());

  test("a remote value read whose last viewer leaves still settles its caller", async () => {
    const answer = gate<number[]>();
    const remote = createRemoteValue<number[]>({ name: "viewed", read: () => answer.promise });
    const viewer = new QueryObserver(queryClient, {
      queryKey: ["remote-value", "viewed"],
      enabled: false
    });
    const leave = viewer.subscribe(() => undefined);
    const outer = queryClient.fetchQuery({ queryKey: ["outer"], queryFn: () => remote.read().then(() => true) });
    await Promise.resolve();
    leave();
    answer.resolve([1]);
    await outer;
    expect(remote.get()).toEqual([1]);
    expect(queryClient.getQueryState(["outer"])?.fetchStatus).toBe("idle");
  });

  test("a remote value stays held after its last viewer leaves", async () => {
    const remote = createRemoteValue<number[]>({ name: "held", read: async () => [7] });
    const viewer = new QueryObserver(queryClient, {
      queryKey: ["remote-value", "held"],
      enabled: false
    });
    const leave = viewer.subscribe(() => undefined);
    await remote.read();
    leave();
    expect(queryClient.getQueryDefaults(["remote-value", "held"]).gcTime).toBe(Infinity);
    expect(remote.get()).toEqual([7]);
  });

  test("a load whose query is removed mid-flight still settles with a fresh read", async () => {
    let reads = 0;
    const first = gate<number>();
    const load = fetchLatestQuery<number>(["k"], () => (++reads === 1 ? first.promise : Promise.resolve(2)));
    queryClient.removeQueries({ queryKey: ["k"], exact: true });
    first.resolve(1);
    expect(await load).toBe(2);
  });

  test("a superseded load settles with the newest result over held data", async () => {
    queryClient.setQueryData(["k"], "held");
    const newest = gate<string>();
    const first = fetchLatestQuery<string>(["k"], ({ signal }) => never(signal));
    const second = fetchLatestQuery(["k"], () => newest.promise);
    newest.resolve("fresh");
    expect(await first).toBe("fresh");
    expect(await second).toBe("fresh");
  });
});
