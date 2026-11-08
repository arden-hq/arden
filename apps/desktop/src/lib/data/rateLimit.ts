export interface RateLimit {
  readonly take: () => boolean;
}

export function createRateLimit({
  intervalMs,
  now = Date.now
}: {
  readonly intervalMs: number;
  readonly now?: () => number;
}): RateLimit {
  let last: number | undefined;
  return {
    take: () => {
      const at = now();
      if (last !== undefined && at - last < intervalMs) return false;
      last = at;
      return true;
    }
  };
}
