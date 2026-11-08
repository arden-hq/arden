import { moduleState } from "@/lib/data/moduleState";

const COALESCE_WINDOW_MS = 200;

interface Lane {
  run: () => Promise<unknown>;
  inFlight: boolean;
  queued: boolean;
  quietAt: number;
  timer: ReturnType<typeof setTimeout> | undefined;
}

const lanes = moduleState(
  () => new Map<string, Lane>(),
  (held) => {
    for (const lane of held.values()) clearTimeout(lane.timer);
  }
);

export function coalesce(
  key: string,
  run: () => Promise<unknown>,
  { windowMs = COALESCE_WINDOW_MS, now = Date.now }: { windowMs?: number; now?: () => number } = {}
): void {
  const lane = lanes().get(key) ?? {
    run,
    inFlight: false,
    queued: false,
    quietAt: 0,
    timer: undefined
  };
  lanes().set(key, lane);
  lane.run = run;
  if (lane.inFlight || lane.queued || now() < lane.quietAt) {
    lane.queued = true;
    if (!lane.inFlight && lane.timer === undefined) schedule(lane, windowMs, now);
    return;
  }
  start(lane, windowMs, now);
}

function start(lane: Lane, windowMs: number, now: () => number): void {
  lane.inFlight = true;
  lane.queued = false;
  lane.quietAt = now() + windowMs;
  void lane
    .run()
    .catch(() => undefined)
    .finally(() => {
      lane.inFlight = false;
      if (lane.queued) schedule(lane, windowMs, now);
    });
}

function schedule(lane: Lane, windowMs: number, now: () => number): void {
  lane.timer = setTimeout(
    () => {
      lane.timer = undefined;
      start(lane, windowMs, now);
    },
    Math.max(0, lane.quietAt - now())
  );
}
