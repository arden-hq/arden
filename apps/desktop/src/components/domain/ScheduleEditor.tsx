import { wallClockWords } from "@arden-hq/std/time";
import {
  useRef,
  useState,
  type JSX,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode
} from "react";
import { AUTOMATION_ACTIVITY_TRIGGERS } from "@arden-hq/protocol/automations";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { EventTriggerEditor, type RunOnlyIf } from "@/components/domain/EventTriggerEditor";
import { useEventCatalog } from "@/hooks/useEventCatalog";
import { type Schedule } from "@/domain/automation/triggerSchedule";
import {
  DAY_MINUTES,
  INTERVAL_UNITS,
  type IntervalUnit,
  type TimeCadence,
  clockOf,
  clockWords,
  fireMinutes,
  fireSentence,
  INTERVAL_UNIT_BY_SUFFIX,
  INTERVAL_UNIT_SUFFIX,
  intervalOf,
  minuteOf,
  parseDays,
  serializeDays,
  unitWord
} from "@/domain/automation/cadence";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { CORNER } from "@/components/layout/corners";
import { haptic } from "@/lib/desktop/haptics";
import { DAY_LABELS } from "@/lib/format/calendarWords";

type StripPart = "at" | "start" | "end" | "move" | "draw";
type StripHandle = Exclude<StripPart, "at" | "draw">;

type HourSpan = "all" | "between";

type ScheduleMode = "every" | "at";

const DEFAULT_WINDOW: { readonly start: string; readonly end: string } = {
  start: "09:00",
  end: "18:00"
};
const END_OF_DAY_CLOCK = "24:00";
const RULER_HOURS = [0, 6, 12, 18, 24] as const;
const MAX_TICKS = 96;

export function ScheduleEditor({
  schedule,
  onChange,
  anchor,
  runOnlyIf
}: {
  schedule: Schedule;
  onChange: (next: Schedule) => void;
  runOnlyIf?: RunOnlyIf | undefined;
  anchor?: number | undefined;
}): JSX.Element {
  const set = (patch: Partial<Schedule>) => onChange({ ...schedule, ...patch });
  const catalog = useEventCatalog();

  switch (schedule.kind) {
    case "at":
    case "every":
      return <TimeEditor schedule={schedule} set={set} anchor={anchor} />;
    case "idle":
      return (
        <div className="min-w-0 grid gap-2">
          <div className="automation-trigger-editor__row min-h-6 pt-2.5 flex flex-wrap items-center gap-1.5 text-muted text-label">
            <span>Run after</span>
            <NumberField
              value={schedule.idleMinutes}
              onChange={(idleMinutes) => set({ idleMinutes })}
              ariaLabel="Minutes"
            />
            <span>{AUTOMATION_ACTIVITY_TRIGGERS.idle.unit}</span>
          </div>
        </div>
      );
    case "count":
      return (
        <div className="min-w-0 grid gap-2">
          <div className="automation-trigger-editor__row min-h-6 pt-2.5 flex flex-wrap items-center gap-1.5 text-muted text-label">
            <span>Run every</span>
            <NumberField
              value={schedule.everyN}
              onChange={(everyN) => set({ everyN })}
              ariaLabel="Turns"
            />
            <span>{AUTOMATION_ACTIVITY_TRIGGERS.count.unit}</span>
          </div>
        </div>
      );
    case "event":
      return (
        <EventTriggerEditor
          schedule={schedule}
          catalog={catalog}
          runOnlyIf={runOnlyIf}
          onChange={set}
        />
      );
  }
}

function TimeEditor({
  schedule,
  set,
  anchor
}: {
  schedule: Schedule;
  set: (patch: Partial<Schedule>) => void;
  anchor: number | undefined;
}): JSX.Element {
  const every = schedule.kind === "every";
  const { text, unit } = splitEvery(schedule.every);
  const byDays = every && unit === "days";
  const allDay = !schedule.start && !schedule.end;
  const cadence = cadenceOf(schedule);
  const sentence = fireSentence(cadence, anchor);

  return (
    <div className="min-w-0 grid gap-2">
      <div className="automation-trigger-editor__row min-h-6 pt-2.5 flex flex-wrap items-center gap-1.5 text-muted text-label">
        <Select
          appearance="sentence-word"
          value={every ? "every" : "at"}
          onChange={(mode) =>
            set(
              mode === "every"
                ? { kind: "every", on: "" }
                : { kind: "at", days: schedule.days.trim() || "daily" }
            )
          }
          options={MODE_OPTIONS}
          aria-label="Schedule type"
        />
        {every ? (
          <>
            <NumberField
              value={text}
              onChange={(n) => set({ every: `${n}${INTERVAL_UNIT_SUFFIX[unit]}` })}
              ariaLabel="Interval"
            />
            <Select
              appearance="sentence-word"
              value={unit}
              onChange={(next) =>
                set(
                  next === "days"
                    ? { every: `${text || "1"}d`, start: "", end: "", days: "" }
                    : { every: `${text || "1"}${INTERVAL_UNIT_SUFFIX[next]}` }
                )
              }
              options={INTERVAL_UNITS.map((option) => ({
                value: option,
                label: unitWord(Number(text) || 1, option)
              }))}
              aria-label="Unit"
            />
            {!byDays && (
              <Select
                appearance="sentence-word"
                value={allDay ? "all" : "between"}
                onChange={(span) =>
                  set(span === "all" ? { start: "", end: "" } : { ...DEFAULT_WINDOW })
                }
                options={SPAN_OPTIONS}
                aria-label="Hours"
              />
            )}
            {!byDays && !allDay && (
              <>
                <TimeField
                  value={schedule.start || "00:00"}
                  onChange={(start) => set({ start })}
                  ariaLabel="From"
                />
                <span>and</span>
                <TimeField
                  value={schedule.end || END_OF_DAY_CLOCK}
                  onChange={(end) => set({ end })}
                  ariaLabel="To"
                />
              </>
            )}
          </>
        ) : (
          <TimeField value={schedule.at} onChange={(at) => set({ at })} ariaLabel="Time" />
        )}
      </div>
      {!byDays && !schedule.on && (
        <DayRow days={schedule.days} onChange={(days) => set({ days })} />
      )}
      {!byDays && !schedule.on && (
        <DayStrip
          cadence={cadence}
          anchor={anchor}
          onAt={every ? undefined : (minute) => set({ at: clockOf(minute) })}
          onWindow={
            every
              ? (from, to) =>
                  set({ start: clockOf(from), end: to >= DAY_MINUTES ? "" : clockOf(to) })
              : undefined
          }
        />
      )}
      <p className="my-0 text-muted text-metadata leading-[var(--leading-metadata)] [&_b]:text-ink-soft [&_b]:font-medium">
        {sentence.before}
        {sentence.strong && <b>{sentence.strong}</b>}
        {sentence.after}
      </p>
    </div>
  );
}

const MODE_OPTIONS = [
  { value: "at", label: "At" },
  { value: "every", label: "Every" }
] as const satisfies ReadonlyArray<{ value: ScheduleMode; label: string }>;
const SPAN_OPTIONS = [
  { value: "all", label: "all day" },
  { value: "between", label: "between" }
] as const satisfies ReadonlyArray<{ value: HourSpan; label: string }>;

function splitEvery(every: string): { text: string; unit: IntervalUnit } {
  const interval = intervalOf(every);
  if (interval) return { text: String(interval.n), unit: interval.unit };
  const match = /^(\d*)([mhd])$/i.exec(every.trim());
  return {
    text: match?.[1] ?? "",
    unit: INTERVAL_UNIT_BY_SUFFIX[match?.[2]?.toLowerCase() ?? "h"] ?? "hours"
  };
}

function cadenceOf(schedule: Schedule): TimeCadence {
  return schedule.kind === "every"
    ? {
        mode: "every",
        every: schedule.every,
        days: schedule.days,
        start: schedule.start,
        end: schedule.end
      }
    : { mode: "at", at: schedule.at, days: schedule.days, on: schedule.on };
}

function NumberField({
  value,
  onChange,
  ariaLabel
}: {
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
}): JSX.Element {
  return (
    <Input
      size="sm"
      value={value}
      inputMode="numeric"
      aria-label={ariaLabel}
      appearance="sentence-number"
      onChange={(event) => onChange(event.target.value.replace(/\D/g, ""))}
    />
  );
}

function TimeField({
  value,
  onChange,
  ariaLabel
}: {
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
}): JSX.Element {
  const [text, setText] = useState(value);
  const valueChanged = useDepsChanged([value]);
  if (valueChanged && minuteOf(text) !== minuteOf(value)) setText(value);
  return (
    <Input
      size="sm"
      value={text}
      aria-label={ariaLabel}
      spellCheck={false}
      appearance="sentence-time"
      onChange={(event) => {
        const next = event.target.value;
        setText(next);
        if (next.trim() === END_OF_DAY_CLOCK) onChange("");
        const minute = minuteOf(next);
        if (minute !== undefined) onChange(clockOf(minute));
      }}
    />
  );
}

function DayRow({ days, onChange }: { days: string; onChange: (days: string) => void }) {
  const chosen = parseDays(days);
  const toggle = (day: number) => {
    const next = new Set(chosen);
    if (next.has(day)) next.delete(day);
    else next.add(day);
    if (next.size === 0) next.add(day);
    onChange(serializeDays(next));
  };
  return (
    <div className="automation-trigger-editor__row min-h-6 pt-2.5 flex flex-wrap items-center gap-1.5 text-muted text-label">
      <span>on</span>
      <MultiChoiceGroup label="Days">
        {DAY_LABELS.map((label, day) => (
          <MultiChoiceOption
            key={label}
            pressed={chosen.has(day)}
            label={label}
            onClick={() => toggle(day)}
          >
            {label.slice(0, 2)}
          </MultiChoiceOption>
        ))}
      </MultiChoiceGroup>
    </div>
  );
}

const SNAP = 15;
const snap = (minute: number) =>
  Math.min(DAY_MINUTES, Math.max(0, Math.round(minute / SNAP) * SNAP));

function DayStrip({
  cadence,
  anchor,
  onAt,
  onWindow
}: {
  cadence: TimeCadence;
  anchor: number | undefined;
  onAt: ((minute: number) => void) | undefined;
  onWindow: ((from: number, to: number) => void) | undefined;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    part: StripPart;
    origin: number;
    from: number;
    to: number;
    lastSnap: string | null;
  } | null>(null);
  const fires = fireMinutes(cadence, anchor);
  const windowed = cadence.mode === "every" && Boolean(cadence.start || cadence.end);
  const from = windowed && cadence.mode === "every" ? (minuteOf(cadence.start) ?? 0) : 0;
  const to =
    windowed && cadence.mode === "every" ? (minuteOf(cadence.end) ?? DAY_MINUTES) : DAY_MINUTES;
  const at = cadence.mode === "at" ? minuteOf(cadence.at) : undefined;
  const pct = (minute: number) => `${((minute / DAY_MINUTES) * 100).toFixed(2)}%`;
  const minuteAt = (clientX: number) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return 0;
    return ((clientX - box.left) / box.width) * DAY_MINUTES;
  };
  const tickOnSnap = (d: NonNullable<typeof drag.current>, key: string) => {
    if (d.lastSnap !== null && d.lastSnap !== key) haptic("alignment");
    d.lastSnap = key;
  };
  const apply = (part: StripPart, minute: number) => {
    const d = drag.current;
    if (!d) return;
    if (part === "at") {
      const next = snap(minute) % DAY_MINUTES;
      tickOnSnap(d, `at:${next}`);
      onAt?.(next);
    } else if (part === "start") {
      const nextFrom = Math.max(0, Math.min(snap(minute), d.to - SNAP));
      tickOnSnap(d, `${nextFrom}:${d.to}`);
      onWindow?.(nextFrom, d.to);
    } else if (part === "end") {
      const nextTo = Math.max(snap(minute), d.from + SNAP);
      tickOnSnap(d, `${d.from}:${nextTo}`);
      onWindow?.(d.from, nextTo);
    } else if (part === "move") {
      const span = d.to - d.from;
      const next = Math.min(DAY_MINUTES - span, Math.max(0, snap(d.from + minute - d.origin)));
      tickOnSnap(d, `${next}:${next + span}`);
      onWindow?.(next, next + span);
    } else {
      const a = snap(Math.min(d.origin, minute));
      const b = snap(Math.max(d.origin, minute));
      if (b - a >= SNAP) {
        tickOnSnap(d, `${a}:${b}`);
        onWindow?.(a, b);
      }
    }
  };
  const onDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (!onAt && !onWindow)) return;
    const minute = minuteAt(event.clientX);
    const part = (event.target as HTMLElement).dataset["part"] as StripHandle | undefined;
    const nearerEnd = Math.abs(minute - from) <= Math.abs(minute - to) ? "start" : "end";
    const end = part === "start" || part === "end" ? nearerEnd : part;
    const kind = onAt ? "at" : (end ?? (windowed ? "move" : "draw"));
    if (kind === "move" && !part && (minute < from || minute > to)) {
      const nearer = Math.abs(minute - from) < Math.abs(minute - to) ? "start" : "end";
      drag.current = { part: nearer, origin: minute, from, to, lastSnap: `${from}:${to}` };
      apply(nearer, minute);
    } else {
      let initialSnap: string | null = `${from}:${to}`;
      if (kind === "at") initialSnap = at === undefined ? null : `at:${at}`;
      drag.current = { part: kind, origin: minute, from, to, lastSnap: initialSnap };
      if (kind === "at") apply("at", minute);
    }
    if ((event.target as HTMLElement).getAttribute("role") === "slider")
      (event.target as HTMLElement).focus();
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onMove = (event: PointerEvent<HTMLDivElement>) =>
    drag.current && apply(drag.current.part, minuteAt(event.clientX));
  const onUp = () => void (drag.current = null);
  const step = (event: KeyboardEvent, value: number, change: (next: number) => void) => {
    const by = event.shiftKey ? 60 : SNAP;
    if (event.key === "ArrowLeft" || event.key === "ArrowDown") change(value - by);
    else if (event.key === "ArrowRight" || event.key === "ArrowUp") change(value + by);
    else return;
    event.preventDefault();
  };
  const clamp = (minute: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, minute));
  const handleClass =
    "absolute top-0 size-3 -translate-x-1/2 rounded-full bg-ink shadow-[0_0_0_2px_var(--card)] cursor-ew-resize transition-[scale] duration-fast ease-out hover:scale-120 active:scale-120 focus-visible:outline-none focus-visible:shadow-[0_0_0_2px_var(--card),var(--focus-ring)] [[data-reduce-motion=true]_&]:transition-none";
  return (
    <div
      ref={ref}
      className="relative h-6 mt-1 data-[editable]:cursor-default data-[editable]:touch-none data-[editable]:select-none"
      data-editable={onAt || onWindow ? "" : undefined}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      <span className="absolute top-1 h-1 rounded-pill left-0 right-0 bg-surface-soft shadow-[inset_0_0_0_1px_var(--edge)]" />
      {windowed && (
        <span
          className="absolute top-1 h-1 [--hit-inset-block:-5px] [--hit-inset-inline:0px] rounded-pill bg-[color-mix(in_oklab,var(--accent)_22%,transparent)] data-[part]:cursor-grab"
          data-part="move"
          data-hit="24"
          style={{ left: pct(from), width: pct(to - from) }}
        />
      )}
      {fires.length <= MAX_TICKS &&
        fires.map((minute) => (
          <span
            key={minute}
            className="absolute top-0.25 w-0.5 h-2.5 -translate-x-1/2 rounded-pill bg-accent"
            style={{ left: pct(minute) }}
            title={clockWords(minute)}
          />
        ))}
      {at !== undefined && onAt && (
        <span
          role="slider"
          tabIndex={0}
          aria-label="Run time"
          aria-valuemin={0}
          aria-valuemax={DAY_MINUTES - 1}
          aria-valuenow={at}
          aria-valuetext={clockWords(at)}
          className={handleClass}
          style={{ left: pct(at) }}
          onKeyDown={(event) =>
            step(event, at, (next) => onAt(((next % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES))
          }
        />
      )}
      {windowed && onWindow && (
        <>
          <span
            role="slider"
            tabIndex={0}
            aria-label="From"
            aria-valuemin={0}
            aria-valuemax={to - SNAP}
            aria-valuenow={from}
            aria-valuetext={clockWords(from)}
            data-part="start"
            className={handleClass}
            style={{ left: pct(from) }}
            onKeyDown={(event) =>
              step(event, from, (next) => onWindow(clamp(next, 0, to - SNAP), to))
            }
          />
          <span
            role="slider"
            tabIndex={0}
            aria-label="To"
            aria-valuemin={from + SNAP}
            aria-valuemax={DAY_MINUTES}
            aria-valuenow={to}
            aria-valuetext={to >= DAY_MINUTES ? wallClockWords("24:00") : clockWords(to)}
            data-part="end"
            className={handleClass}
            style={{ left: pct(to) }}
            onKeyDown={(event) =>
              step(event, to, (next) => onWindow(from, clamp(next, from + SNAP, DAY_MINUTES)))
            }
          />
        </>
      )}
      {RULER_HOURS.map((hour) => (
        <span
          key={hour}
          className="absolute top-3 text-muted type-meta-strong text-metadata -translate-x-1/2 pointer-events-none data-[edge=start]:translate-x-0 data-[edge=end]:-translate-x-full"
          data-edge={hourEdge(hour)}
          style={{ left: pct(hour * 60) }}
          aria-hidden
        >
          {String(hour).padStart(2, "0")}
        </span>
      ))}
    </div>
  );
}

function hourEdge(hour: number): "start" | "end" | undefined {
  if (hour === 0) return "start";
  if (hour === 24) return "end";
  return undefined;
}

function MultiChoiceGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      className="multi-choice inline-flex gap-0.5 p-0.5 rounded-control bg-[var(--well)] [--surface-radius:var(--r-control)] [--surface-inset:var(--space-0-5)]"
      {...CORNER.control}
      role="group"
      aria-label={label}
    >
      {children}
    </div>
  );
}

function MultiChoiceOption({
  label,
  pressed,
  onClick,
  children
}: {
  label: string;
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="min-w-[var(--control-size-sm)] h-5 px-1 text-muted text-metadata font-medium transition-colors duration-fast ease-out aria-[pressed=true]:text-ink aria-[pressed=true]:bg-[var(--control-selected-bg)] aria-[pressed=true]:shadow-[0_0_0_1px_light-dark(var(--shadow-edge),transparent)]"
      {...CORNER.fill}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
