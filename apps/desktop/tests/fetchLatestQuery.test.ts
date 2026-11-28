import { beforeEach, describe, expect, test } from "bun:test";
import { fetchLatestQuery, queryClient } from "@/lib/data/queryClient";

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
    await expect(first).rejects.toThrow("boom");
    await expect(second).rejects.toThrow("boom");
  });

  test("a later load after settling runs fresh", async () => {
    expect(await fetchLatestQuery(["k"], async () => 1)).toBe(1);
    expect(await fetchLatestQuery(["k"], async () => 2)).toBe(2);
  });
});

describe("cancellation owner", () => {
  test("only queryClient.ts cancels queries", async () => {
    const offenders: string[] = [];
    for await (const file of new Bun.Glob("src/**/*.{ts,tsx}").scan(".")) {
      if (file === "src/lib/data/queryClient.ts") continue;
      if ((await Bun.file(file).text()).includes("cancelQueries")) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});
