import clsx from "clsx";
import { Stack } from "@/components/layout/Layout";
import type { ReactNode } from "react";
import type { StatusTone } from "@/lib/theme/statusTone";

const METER_LEVEL = { level: "level" } as const;
type MeterLevel = (typeof METER_LEVEL)[keyof typeof METER_LEVEL];

interface MeterProps {
  value: number;
  max?: number;
  tone?: StatusTone | MeterLevel;
  role?: MeterPropsRole;
  label?: string;
  className?: string;
}

const METER_PROPS_ROLE = { progressbar: "progressbar", meter: "meter" } as const;
type MeterPropsRole = (typeof METER_PROPS_ROLE)[keyof typeof METER_PROPS_ROLE];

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
  return (
    <span
      className={clsx("arden-meter", className)}
      data-tone={tone === METER_LEVEL.level ? levelTone(fraction) : tone}
      data-size={role === METER_PROPS_ROLE.meter ? "md" : "sm"}
      role={role}
      aria-label={label}
      aria-valuenow={known ? Math.round(value) : undefined}
      aria-valuemin={known ? 0 : undefined}
      aria-valuemax={known ? max : undefined}
    >
      <span className="arden-meter__fill" style={{ width: `${fraction * 100}%` }} />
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
      className={clsx("arden-meter", className)}
      data-size="lg"
      data-segmented
      data-loading={loading || undefined}
      role={label === undefined ? undefined : "img"}
      aria-label={label}
    >
      {segments.map((segment) => (
        <span
          key={segment.key}
          className="arden-meter__segment"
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
      className={clsx("arden-meter-field", className)}
      data-bar={bar || undefined}
      data-compact={compact || undefined}
    >
      {(label !== undefined || readout !== undefined) && (
        <span className="arden-meter-field__head">
          {label !== undefined && <span>{label}</span>}
          {readout !== undefined && (
            <Stack row nowrap push>
              <span className="arden-meter-field__readout">{readout}</span>
            </Stack>
          )}
        </span>
      )}
      {children}
    </span>
  );
}
