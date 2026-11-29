import clsx from "clsx";
import { Stack } from "@/components/layout/Layout";
import type { ReactNode } from "react";
import type { StatusTone } from "@/lib/theme/statusTone";

type MeterLevel = "level";

interface MeterProps {
  value: number;
  max?: number;
  tone?: StatusTone | MeterLevel;
  role?: MeterPropsRole;
  label?: string;
  className?: string;
}

type MeterPropsRole = "progressbar" | "meter";

const TONE_BG: Record<StatusTone, string> = {
  neutral: "bg-muted",
  ok: "bg-ok",
  warn: "bg-warn",
  bad: "bg-bad",
  accent: "bg-accent",
  ink: "bg-ink",
  quiet: "bg-whisper"
};

function levelTone(fraction: number): StatusTone {
  if (fraction >= 0.9) return "bad";
  return fraction >= 0.7 ? "warn" : "ink";
}

export function Meter({
  value,
  max = 100,
  tone = "accent",
  role = "progressbar",
  label,
  className
}: MeterProps): React.JSX.Element {
  const known = max > 0;
  const fraction = known ? Math.min(1, Math.max(0, value / max)) : 0;
  const resolved = tone === "level" ? levelTone(fraction) : tone;
  return (
    <span
      className={clsx(
        "relative block w-full overflow-hidden rounded-pill bg-line",
        role === "meter" ? "h-1.5" : "h-1",
        className
      )}
      data-tone={resolved}
      data-size={role === "meter" ? "md" : "sm"}
      role={role}
      aria-label={label}
      aria-valuenow={known ? Math.round(value) : undefined}
      aria-valuemin={known ? 0 : undefined}
      aria-valuemax={known ? max : undefined}
    >
      <span
        className={clsx(
          "absolute inset-y-0 left-0 [border-radius:inherit] transition-[width] duration-panel ease-out motion-reduce:transition-none",
          TONE_BG[resolved]
        )}
        style={{ width: `${fraction * 100}%` }}
      />
    </span>
  );
}

interface MeterSegment {
  key: string;
  value: number;
  color: string;
  title?: string;
}

export function SegmentedMeter({
  segments,
  loading = false,
  label,
  className
}: {
  segments: ReadonlyArray<MeterSegment>;
  loading?: boolean;
  label?: string;
  className?: string;
}): React.JSX.Element {
  return (
    <div
      className={clsx(
        "relative w-full h-2.5 overflow-hidden flex gap-0.5 rounded-mark hover:[&>span:not(:hover)]:opacity-45",
        loading ? "bg-line" : "bg-transparent",
        className
      )}
      data-size="lg"
      data-segmented
      data-loading={loading || undefined}
      role={label === undefined ? undefined : "img"}
      aria-label={label}
    >
      {segments.map((segment) => (
        <span
          key={segment.key}
          className="block min-w-0.75 transition-opacity duration-fast ease-out"
          title={segment.title}
          style={{ background: segment.color, flexGrow: segment.value }}
        />
      ))}
    </div>
  );
}

export function MeterField({
  label,
  readout,
  children,
  className,
  bar = false,
  compact = false
}: {
  label?: ReactNode;
  readout?: ReactNode;
  children: ReactNode;
  className?: string;
  bar?: boolean;
  compact?: boolean;
}): React.JSX.Element {
  return (
    <span
      className={clsx(
        "grid gap-1.5 min-w-0",
        compact ? "w-32 max-w-full" : bar && "w-[var(--bar-width)] max-w-full",
        className
      )}
      data-bar={bar || undefined}
      data-compact={compact || undefined}
    >
      {(label !== undefined || readout !== undefined) && (
        <span className="flex gap-2 text-ink-soft text-label whitespace-nowrap">
          {label !== undefined && <span>{label}</span>}
          {readout !== undefined && (
            <Stack row nowrap push>
              <span className="text-muted tabular-nums">{readout}</span>
            </Stack>
          )}
        </span>
      )}
      {children}
    </span>
  );
}
