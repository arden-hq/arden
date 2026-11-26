import { ICON } from "@/lib/theme/icons";
import { useRef, useState } from "react";
import { usePollLoop } from "@/lib/react/usePollLoop";
import clsx from "clsx";
import { DotLoader, type DotLoaderVariant } from "@/components/ui/DotLoader";
import { DOT_LOADER_STRIPS } from "@/components/ui/dot-loader/strips";

const FLIP_MS = 600;
const CHANNEL_LAG_MS = 132;

const easeInOut = (t: number): number =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

const RUN_MOTION = {
  drip: "drip",
  click: "click",
  tighten: "tighten",
  breathe: "breathe"
} as const satisfies Record<string, DotLoaderVariant>;

type RunMotion = (typeof RUN_MOTION)[keyof typeof RUN_MOTION];

const SHAPES: Record<
  RunMotion,
  { leave: readonly [number, number]; entry: number; turn: (p: number) => number }
> = {
  drip: { leave: [0.35, 0.87], entry: 0.5, turn: (p) => p * 120 },
  click: { leave: [0.6, 0.98], entry: 0.6, turn: (p) => easeInOut(Math.min(1, p / 0.55)) * 60 },
  tighten: { leave: [0.94, 1], entry: 0, turn: (p) => p * 60 },
  breathe: { leave: [0.9, 1], entry: 0, turn: () => 0 }
};

interface Shown {
  readonly motion: RunMotion;
  readonly turn: number;
  readonly mount: number;
}

function progressOf(host: HTMLElement | null): number | undefined {
  const strips = host?.querySelectorAll<HTMLElement>(".dot-loader__strip");
  const progress = strips?.[strips.length - 1]
    ?.getAnimations()[0]
    ?.effect?.getComputedTiming().progress;
  return progress ?? undefined;
}

export type RunWork = "model" | "tool" | "compacting";

const MOTION: Record<RunWork, RunMotion> = {
  model: "drip",
  tool: "click",
  compacting: "tighten"
};

export function RunDotLoader({
  work,
  paused,
  className
}: {
  work: RunWork;
  paused: boolean;
  className?: string;
}): React.JSX.Element {
  const host = useRef<HTMLSpanElement>(null);
  const motion: RunMotion = paused ? "breathe" : MOTION[work];
  const [shown, setShown] = useState<Shown>({ motion, turn: 0, mount: 0 });

  usePollLoop(
    () => () => {
      const shape = SHAPES[shown.motion];
      const durationMs = DOT_LOADER_STRIPS[shown.motion].durationMs;
      const p = progressOf(host.current);
      const [lo, hi] = shape.leave;
      const atRing = p === undefined || (p >= lo && p + CHANNEL_LAG_MS / durationMs <= hi);
      if (!atRing) return ((lo - p + 1) % 1) * durationMs + 16;
      const next = SHAPES[motion];
      const at = shown.turn + shape.turn(p ?? 0);
      setShown((s) => ({
        motion,
        turn: (((at - next.turn(next.entry)) % 60) + 60) % 60,
        mount: s.mount + 1
      }));
      return null;
    },
    {
      enabled: shown.motion !== motion,
      firstMs: motion === RUN_MOTION.drip ? FLIP_MS : 0,
      restartOn: [motion, shown]
    }
  );

  return (
    <span
      ref={host}
      className={clsx("run-dot-loader", className)}
      style={{ rotate: `${shown.turn}deg` }}
    >
      <DotLoader
        key={shown.mount}
        variant={shown.motion}
        size={ICON.MD}
        phase={shown.mount === 0 ? 0 : SHAPES[shown.motion].entry}
      />
    </span>
  );
}
