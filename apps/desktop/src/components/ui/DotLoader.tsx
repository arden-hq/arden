import clsx from "clsx";
import { DOT_LOADER_STRIPS } from "@/components/ui/dot-loader/strips";
import { withCssVars } from "@/lib/dom/cssVars";
import { DOT_LOADER_CHROMA, type DotLoaderChroma } from "@/components/ui/DotLoaderValues";

export type DotLoaderVariant = keyof typeof DOT_LOADER_STRIPS;

type DotLoaderSize = 16 | 20;

const CHANNELS = [
  { lagMs: 0, scale: 0.88 },
  { lagMs: 66, scale: 1 },
  { lagMs: 132, scale: 1.12 }
] as const;

export function DotLoader({
  variant,
  chroma = "motion",
  size = 16,
  still = false,
  paused = false,
  phase = 0,
  className
}: {
  variant: DotLoaderVariant;
  chroma?: DotLoaderChroma;
  size?: DotLoaderSize;
  still?: boolean;
  paused?: boolean;
  phase?: number;
  className?: string;
}): React.JSX.Element {
  const strip = DOT_LOADER_STRIPS[variant];
  const style = withCssVars({
    "--dot-loader-size": `${size}px`,
    "--dot-loader-frames": strip.frames,
    "--dot-loader-duration": `${strip.durationMs}ms`,
    "--dot-loader-rest": strip.rest,
    "--dot-loader-start": `${-phase * strip.durationMs}ms`,
    "--dot-loader-strip": `url("${strip.urls[size]}")`
  });
  const layers = chroma === DOT_LOADER_CHROMA.none ? [undefined] : CHANNELS;
  return (
    <span
      aria-hidden
      className={clsx(
        "dot-loader",
        `dot-loader--${chroma}`,
        still && "dot-loader--still",
        paused && "dot-loader--paused",
        className
      )}
      style={style}
    >
      {layers.map((channel, i) => (
        <span
          key={i}
          className="dot-loader__layer"
          style={
            channel &&
            withCssVars({
              "--dot-loader-delay":
                chroma === DOT_LOADER_CHROMA.motion
                  ? `${channel.lagMs - CHANNELS[2].lagMs}ms`
                  : "0ms",
              "--dot-loader-scale": chroma === DOT_LOADER_CHROMA.radial ? channel.scale : 1
            })
          }
        >
          <span className="dot-loader__strip" />
        </span>
      ))}
    </span>
  );
}
