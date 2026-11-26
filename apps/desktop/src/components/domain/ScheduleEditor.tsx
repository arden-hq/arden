import { wallClockWords } from "@arden-hq/std/time";
import { useRef, useState, type JSX, type KeyboardEvent, type PointerEvent } from "react";
import { AUTOMATION_ACTIVITY_TRIGGERS } from "@arden-hq/protocol/automations";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { EventTriggerEditor, type RunOnlyIf } from "@/components/domain/EventTriggerEditor";
import { useEventCatalog } from "@/hooks/useEventCatalog";
import { type Schedule, SCHEDULE_KIND } from "@/domain/automation/triggerSchedule";
import {
  DAY_MINUTES,
  INTERVAL_UNIT,
  INTERVAL_UNITS,
  type IntervalUnit,
  TIME_CADENCE_MODE,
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
import "@/components/domain/trigger-editor.css";
import { MultiChoiceGroup, MultiChoiceOption } from "@/components/layout/MultiChoiceGroup";
import { KEY } from "@/lib/dom/keys";
import { ARIA_ROLE } from "@/lib/dom/ariaValues";
import { DAY_LABELS } from "@/lib/format/calendarWords";

const STRIP_PART = { at: "at", start: "start", end: "end", move: "move", draw: "draw" } as const;
type StripPart = (typeof STRIP_PART)[keyof typeof STRIP_PART];
type StripHandle = Exclude<StripPart, typeof STRIP_PART.at | typeof STRIP_PART.draw>;

const HOUR_SPAN = { all: "all", between: "between" } as const;
type HourSpan = (typeof HOUR_SPAN)[keyof typeof HOUR_SPAN];

type ScheduleMode = (typeof TIME_CADENCE_MODE)[keyof typeof TIME_CADENCE_MODE];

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
    case SCHEDULE_KIND.at:
    case SCHEDULE_KIND.every:
      return <TimeEditor schedule={schedule} set={set} anchor={anchor} />;
    case SCHEDULE_KIND.idle:
      return (
        <div className="automation-trigger-editor">
          <div className="automation-trigger-editor__row">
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
    case SCHEDULE_KIND.count:
      return (
        <div className="automation-trigger-editor">
          <div className="automation-trigger-editor__row">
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
    case SCHEDULE_KIND.event:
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
  const every = schedule.kind === SCHEDULE_KIND.every;
  const { text, unit } = splitEvery(schedule.every);
  const byDays = every && unit === INTERVAL_UNIT.days;
  const allDay = !schedule.start && !schedule.end;
  const cadence = cadenceOf(schedule);
  const sentence = fireSentence(cadence, anchor);

  return (
    <div className="automation-trigger-editor">
      <div className="automation-trigger-editor__row">
        <Select
          appearance="sentence-word"
          value={every ? "every" : "at"}
          onChange={(mode) =>
            set(
              mode === TIME_CADENCE_MODE.every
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
                  next === INTERVAL_UNIT.days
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
                value={allDay ? HOUR_SPAN.all : HOUR_SPAN.between}
                onChange={(span) =>
                  set(span === HOUR_SPAN.all ? { start: "", end: "" } : { ...DEFAULT_WINDOW })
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
      <p className="automation-trigger-editor__sentence">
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
  { value: HOUR_SPAN.all, label: "all day" },
  { value: HOUR_SPAN.between, label: "between" }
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
  return schedule.kind === SCHEDULE_KIND.every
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
    <div className="automation-trigger-editor__row">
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
  } | null>(null);
  const fires = fireMinutes(cadence, anchor);
  const windowed =
    cadence.mode === TIME_CADENCE_MODE.every && Boolean(cadence.start || cadence.end);
  const from =
    windowed && cadence.mode === TIME_CADENCE_MODE.every ? (minuteOf(cadence.start) ?? 0) : 0;
  const to =
    windowed && cadence.mode === TIME_CADENCE_MODE.every
      ? (minuteOf(cadence.end) ?? DAY_MINUTES)
      : DAY_MINUTES;
  const at = cadence.mode === TIME_CADENCE_MODE.at ? minuteOf(cadence.at) : undefined;
  const pct = (minute: number) => `${((minute / DAY_MINUTES) * 100).toFixed(2)}%`;
  const minuteAt = (clientX: number) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return 0;
    return ((clientX - box.left) / box.width) * DAY_MINUTES;
  };
  const apply = (part: StripPart, minute: number) => {
    const d = drag.current;
    if (!d) return;
    if (part === STRIP_PART.at) onAt?.(snap(minute) % DAY_MINUTES);
    else if (part === STRIP_PART.start)
      onWindow?.(Math.max(0, Math.min(snap(minute), d.to - SNAP)), d.to);
    else if (part === STRIP_PART.end) onWindow?.(d.from, Math.max(snap(minute), d.from + SNAP));
    else if (part === STRIP_PART.move) {
      const span = d.to - d.from;
      const next = Math.min(DAY_MINUTES - span, Math.max(0, snap(d.from + minute - d.origin)));
      onWindow?.(next, next + span);
    } else {
      const a = snap(Math.min(d.origin, minute));
      const b = snap(Math.max(d.origin, minute));
      if (b - a >= SNAP) onWindow?.(a, b);
    }
  };
  const onDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (!onAt && !onWindow)) return;
    const minute = minuteAt(event.clientX);
    const part = (event.target as HTMLElement).dataset["part"] as StripHandle | undefined;
    const nearerEnd =
      Math.abs(minute - from) <= Math.abs(minute - to) ? STRIP_PART.start : STRIP_PART.end;
    const end = part === STRIP_PART.start || part === STRIP_PART.end ? nearerEnd : part;
    const kind = onAt ? STRIP_PART.at : (end ?? (windowed ? STRIP_PART.move : STRIP_PART.draw));
    if (kind === STRIP_PART.move && !part && (minute < from || minute > to)) {
      const nearer =
        Math.abs(minute - from) < Math.abs(minute - to) ? STRIP_PART.start : STRIP_PART.end;
      drag.current = { part: nearer, origin: minute, from, to };
      apply(nearer, minute);
    } else {
      drag.current = { part: kind, origin: minute, from, to };
      if (kind === STRIP_PART.at) apply(STRIP_PART.at, minute);
    }
    if ((event.target as HTMLElement).getAttribute("role") === ARIA_ROLE.slider)
      (event.target as HTMLElement).focus();
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onMove = (event: PointerEvent<HTMLDivElement>) =>
    drag.current && apply(drag.current.part, minuteAt(event.clientX));
  const onUp = () => void (drag.current = null);
  const step = (event: KeyboardEvent, value: number, change: (next: number) => void) => {
    const by = event.shiftKey ? 60 : SNAP;
    if (event.key === KEY.arrowLeft || event.key === KEY.arrowDown) change(value - by);
    else if (event.key === KEY.arrowRight || event.key === KEY.arrowUp) change(value + by);
    else return;
    event.preventDefault();
  };
  const clamp = (minute: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, minute));
  return (
    <div
      ref={ref}
      className="automation-trigger-editor__strip"
      data-editable={onAt || onWindow ? "" : undefined}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      <span className="automation-trigger-editor__strip-track" />
      {windowed && (
        <span
          className="automation-trigger-editor__strip-window"
          data-part="move"
          data-hit="24"
          data-hit-reach="strip"
          style={{ left: pct(from), width: pct(to - from) }}
        />
      )}
      {fires.length <= MAX_TICKS &&
        fires.map((minute) => (
          <span
            key={minute}
            className="automation-trigger-editor__strip-tick"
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
          className="automation-trigger-editor__strip-handle"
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
            className="automation-trigger-editor__strip-handle"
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
            className="automation-trigger-editor__strip-handle"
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
          className="automation-trigger-editor__strip-hour"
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
