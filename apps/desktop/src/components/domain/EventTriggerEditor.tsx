import { appEventLabel } from "@/domain/automation/appEvents";
import { useState, type JSX, type ReactNode } from "react";
import { motion, useReducedMotionConfig } from "motion/react";
import { usePresenceInert } from "@/lib/motion/presence";
import { PopPresence } from "@/components/ui/PopPresence";
import {
  ALL_DAY_EVENT_HOUR_WORDS,
  AUTOMATION_EVENTS,
  type AutomationCondition,
  type AutomationOldCondition,
  type AutomationEventCatalogEntry,
  type AutomationEventCatalogField,
  type AutomationEventType
} from "@arden-hq/protocol/automations";
import { X } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import type { JsonValue } from "@arden-hq/protocol";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import {
  hasOldCondition,
  keepOldCondition,
  RUN_ONLY_IF_MAX,
  givenOperand,
  shownOperand,
  type ConditionRow,
  type KeptCondition,
  type Schedule
} from "@/domain/automation/triggerSchedule";
import { fieldsForEvent } from "@/hooks/useEventCatalog";
import { OP_LABELS } from "@/api/eventCatalog";
import { ICON } from "@/lib/theme/icons";
import { arrivingRowMotion, reducedRowMotion } from "@/lib/motion/rowMotion";
import { EXIT_FAST, MOTION, ROW_EXIT, SPRING_LAYOUT } from "@/lib/motion/tokens";
import { Badge } from "@/components/ui/Badge";
import { EndSlot } from "@/components/ui/EndSlot";
import { endMarks, type LineEnd } from "@/components/ui/lineEnd";
import { Textarea } from "@/components/ui/Textarea";
import { CORNER } from "@/components/layout/corners";

const ONLY_IF_CLASS =
  "grid grid-cols-[0.625rem_auto_minmax(0,1fr)] items-start gap-x-1.5 text-muted text-[length:var(--text-label)] before:content-[''] before:h-3.5 before:-mt-1 before:ml-1 before:border-l before:border-b before:border-line-strong before:rounded-bl-mark";

type BooleanText = "true" | "false";

export interface RunOnlyIf {
  readonly old: AutomationOldCondition | undefined;
}

export function EventTriggerEditor({
  schedule,
  catalog,
  runOnlyIf,
  onChange
}: {
  schedule: Schedule;
  catalog: ReadonlyArray<AutomationEventCatalogEntry>;
  runOnlyIf?: RunOnlyIf | undefined;
  onChange: (patch: Partial<Schedule>) => void;
}): JSX.Element {
  const entry = catalog.find((candidate) => candidate.event_type === schedule.event);
  if (runOnlyIf !== undefined) {
    return (
      <div className="min-w-0 grid gap-2">
        {schedule.event === "event_approaching" && (
          <LeadRow schedule={schedule} onChange={onChange} />
        )}
        {schedule.mcpEvent !== null && <AppEventRow schedule={schedule} />}
        <RunOnlyIfField schedule={schedule} old={runOnlyIf.old} onChange={onChange} />
      </div>
    );
  }

  return (
    <div className="min-w-0 grid gap-2">
      <EventHeading schedule={schedule} onChange={onChange} />
      {entry === undefined ? (
        <p
          className="my-0 text-muted text-metadata leading-[var(--leading-metadata)]"
          role="status"
        >
          Connect this event source to edit its conditions.
        </p>
      ) : (
        <ConditionRows
          event={schedule.event}
          fields={fieldsForEvent([...catalog], schedule.event)}
          rows={schedule.conditions}
          nested={schedule.nestedCondition}
          onChange={(conditions) => onChange({ conditions })}
        />
      )}
    </div>
  );
}

function EventHeading({
  schedule,
  onChange
}: {
  schedule: Schedule;
  onChange: (patch: Partial<Schedule>) => void;
}): JSX.Element {
  if (schedule.event === "event_approaching") {
    return <LeadRow schedule={schedule} onChange={onChange} />;
  }
  if (schedule.mcpEvent !== null) return <AppEventRow schedule={schedule} />;
  return (
    <div className="automation-trigger-editor__row min-h-6 pt-2.5 flex flex-wrap items-center gap-1.5 text-muted text-label">
      <span>{AUTOMATION_EVENTS[schedule.event].sentence}</span>
    </div>
  );
}

function AppEventRow({ schedule }: { schedule: Schedule }): JSX.Element | null {
  const app = schedule.mcpEvent;
  if (app === null) return null;
  const filters =
    Object.keys(app.arguments).length === 0 ? "" : ` (${JSON.stringify(app.arguments)})`;
  return (
    <div className="automation-trigger-editor__row min-h-6 pt-2.5 flex flex-wrap items-center gap-1.5 text-muted text-label">
      <span>
        Runs for each “{appEventLabel(app.event)}” event {app.server} sends{filters}.
      </span>
    </div>
  );
}

function LeadRow({
  schedule,
  onChange
}: {
  schedule: Schedule;
  onChange: (patch: Partial<Schedule>) => void;
}): JSX.Element {
  return (
    <div className="automation-trigger-editor__row min-h-6 pt-2.5 flex flex-wrap items-center gap-1.5 text-muted text-label">
      <span>Run</span>
      <Input
        size="sm"
        value={schedule.lead}
        inputMode="numeric"
        placeholder="15"
        aria-label="Minutes before"
        appearance="sentence-number"
        onChange={(event) => onChange({ lead: event.target.value.replace(/\D/g, "") })}
      />
      <span>minutes before an event starts (all-day: {ALL_DAY_EVENT_HOUR_WORDS})</span>
    </div>
  );
}

function RunOnlyIfField({
  schedule,
  old,
  onChange
}: {
  schedule: Schedule;
  old: AutomationOldCondition | undefined;
  onChange: (patch: Partial<Schedule>) => void;
}): JSX.Element {
  const each = AUTOMATION_EVENTS[schedule.event].each;
  const kept = old === undefined ? undefined : keepOldCondition(schedule.runOnlyIf, old);
  const [open, setOpen] = useState(schedule.runOnlyIf.trim() !== "");
  const [added, setAdded] = useState(false);
  const filtered = open || schedule.runOnlyIf.trim() !== "";
  return (
    <div
      className="grid gap-1.5 [&>.arden-button]:justify-self-start"
      role="group"
      aria-label="Run only if"
    >
      {filtered ? (
        <OnlyIfField
          value={schedule.runOnlyIf}
          maxLength={RUN_ONLY_IF_MAX}
          placeholder={`Describe which ${each} counts`}
          autoFocus={added}
          onChange={(runOnlyIf) => onChange({ runOnlyIf })}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            setAdded(false);
            if (schedule.runOnlyIf.trim() === "") setOpen(false);
          }}
          onClear={() => {
            setOpen(false);
            setAdded(false);
            onChange({ runOnlyIf: "" });
          }}
        />
      ) : (
        <OnlyIfAdd
          onAdd={() => {
            setOpen(true);
            setAdded(true);
          }}
        />
      )}
      {hasOldCondition(schedule) && (
        <>
          <span className="w-full -mb-0.5 text-muted type-meta-strong">
            And
            <Badge tone="accent" shape="rounded" className="ml-1.5">
              Old condition
            </Badge>
          </span>
          {old !== undefined && (
            <p className="my-0 text-muted text-metadata leading-[var(--leading-metadata)]">
              {old.words}
            </p>
          )}
          <div className="flex gap-2">
            {kept !== undefined && (
              <Button
                size="sm"
                variant="secondary"
                disabled={kept.kind !== "sentence"}
                title={keptTitle(kept)}
                onClick={() => {
                  if (kept.kind !== "sentence") return;
                  onChange({
                    conditions: [],
                    nestedCondition: null,
                    runOnlyIf: kept.sentence
                  });
                }}
              >
                {schedule.runOnlyIf.trim() === "" ? "Use as sentence" : "Add to sentence"}
              </Button>
            )}
            <Button
              size="sm"
              variant="quiet"
              onClick={() => onChange({ conditions: [], nestedCondition: null })}
            >
              Remove
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function keptTitle(kept: KeptCondition): string | undefined {
  switch (kept.kind) {
    case "sentence":
      return undefined;
    case "unreadable":
      return "Some of its fields have no words";
    case "too_long":
      return `Together they pass ${RUN_ONLY_IF_MAX} characters`;
  }
}

interface RowKeys {
  readonly keys: readonly string[];
  readonly next: number;
}

const NO_ROW_KEYS: RowKeys = { keys: [], next: 0 };

function fitRowKeys(keyed: RowKeys, length: number): RowKeys {
  if (keyed.keys.length === length) return keyed;
  if (keyed.keys.length > length) return { ...keyed, keys: keyed.keys.slice(0, length) };
  const keys = [...keyed.keys];
  let next = keyed.next;
  while (keys.length < length) keys.push(`condition-${next++}`);
  return { keys, next };
}

function ConditionRows({
  event,
  fields,
  rows,
  nested,
  onChange
}: {
  event: AutomationEventType;
  fields: ReadonlyArray<AutomationEventCatalogField>;
  rows: ReadonlyArray<ConditionRow>;
  nested: AutomationCondition | null;
  onChange: (rows: ConditionRow[]) => void;
}): JSX.Element | null {
  const [keyed, setKeyed] = useState<RowKeys>(NO_ROW_KEYS);
  const fitted = fitRowKeys(keyed, rows.length);
  if (fitted !== keyed) setKeyed(fitted);
  const keys = fitted.keys;

  if (nested !== null) {
    return (
      <OnlyWhen>
        <p className="my-0 text-muted text-metadata leading-[var(--leading-metadata)]">
          Your conditions are saved. Ask Arden to change them; this editor can’t edit this format.
        </p>
      </OnlyWhen>
    );
  }
  const first = fields[0];
  if (first === undefined) return null;
  const firstOperator = first.operators[0];
  if (firstOperator === undefined) return null;

  const blankRow = (): ConditionRow => ({
    kind: "compare",
    field: first.field,
    op: firstOperator,
    operand: givenOperand(first.type === "bool" ? false : "")
  });
  const update = (index: number, patch: Partial<ConditionRow>): void => {
    onChange(rows.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)));
  };
  const removeAt = (index: number): void => {
    setKeyed((current) => ({
      ...current,
      keys: current.keys.filter((_, keyIndex) => keyIndex !== index)
    }));
    onChange(rows.filter((_, rowIndex) => rowIndex !== index));
  };
  const fieldFor = (field: string): AutomationEventCatalogField | undefined =>
    fields.find((candidate) => candidate.field === field);

  return (
    <OnlyWhen>
      {rows.length > 0 && (
        <div className="min-w-0 grid gap-1.5">
          <PopPresence>
            {rows.map((row, index) => {
              const field = fieldFor(row.field);
              const operators = field?.operators ?? [];
              const shown = shownOperand(row.operand);
              return (
                <ConditionItem key={keys[index]}>
                  <Select
                    value={row.field}
                    onChange={(value) => {
                      const nextField = fieldFor(value);
                      const firstNextOperator = nextField?.operators[0];
                      if (nextField === undefined || firstNextOperator === undefined) return;
                      const nextOperator = nextField.operators.find(
                        (operator) => operator === row.op
                      );
                      const emptyValue = nextField.type === "bool" ? false : "";
                      update(index, {
                        field: nextField.field,
                        op: nextOperator ?? firstNextOperator,
                        operand:
                          nextField.type === field?.type ? row.operand : givenOperand(emptyValue)
                      });
                    }}
                    options={fields.map((option) => ({
                      value: option.field,
                      label: option.label
                    }))}
                    aria-label="Field"
                    className="[grid-area:field]"
                  />
                  <Select
                    value={row.op}
                    onChange={(op) => update(index, { op })}
                    options={operators.map((operator) => ({
                      value: operator,
                      label: OP_LABELS[operator]
                    }))}
                    aria-label="Comparison"
                    className="[grid-area:op]"
                  />
                  <Button
                    iconOnly
                    size="xs"
                    className="[grid-area:remove]"
                    aria-label={`Remove condition ${index + 1}`}
                    title="Remove condition"
                    onClick={() => removeAt(index)}
                  >
                    <X size={ICON.SM} />
                  </Button>
                  {row.op !== "exists" &&
                    (field?.type === "bool" ? (
                      <Select
                        value={typeof shown === "boolean" ? (`${shown}` as const) : ""}
                        onChange={(value: BooleanText) =>
                          update(index, { operand: givenOperand(value === "true") })
                        }
                        options={[
                          { value: "true", label: "True" },
                          { value: "false", label: "False" }
                        ]}
                        aria-label="Value"
                        className="[grid-area:value]"
                      />
                    ) : (
                      <Input
                        size="sm"
                        value={shown === null ? "" : String(shown)}
                        onChange={(event) =>
                          update(index, {
                            operand: givenOperand(
                              coerceConditionValue(event.target.value, field?.type)
                            )
                          })
                        }
                        placeholder={field?.hint || "value"}
                        aria-label="Value"
                        className="[grid-area:value]"
                      />
                    ))}
                </ConditionItem>
              );
            })}
          </PopPresence>
        </div>
      )}
      <Button
        variant="ghost"
        size="sm"
        textRole="add"
        onClick={() => onChange([...rows, blankRow()])}
      >
        Add a condition
      </Button>
      <p className="my-0 text-muted text-metadata leading-[var(--leading-metadata)]">
        {rows.length > 0
          ? "Runs only when every condition matches."
          : `No conditions: runs for every ${AUTOMATION_EVENTS[event].each}.`}
      </p>
    </OnlyWhen>
  );
}

function OnlyWhen({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div
      className="grid gap-1.5 [&>.arden-button]:justify-self-start"
      role="group"
      aria-label="Only when"
    >
      <span className="w-full -mb-0.5 text-muted type-meta-strong">Only when</span>
      {children}
    </div>
  );
}

function ConditionItem({ children }: { children: ReactNode }): JSX.Element {
  const reducedMotion = useReducedMotionConfig();
  const presence = usePresenceInert();
  const rowMotion = reducedMotion ? reducedRowMotion : arrivingRowMotion;
  return (
    <motion.div
      className="min-w-0 p-2 grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] [grid-template-areas:'field_op_remove'_'value_value_value'] items-center gap-1.5 rounded-card bg-[var(--card)] shadow-sm"
      {...presence}
      layout={!reducedMotion}
      initial={rowMotion.initial}
      animate={rowMotion.animate}
      exit={
        reducedMotion
          ? { opacity: 0, transition: { duration: MOTION.reduced } }
          : { ...ROW_EXIT, transition: EXIT_FAST }
      }
      transition={
        reducedMotion ? rowMotion.transition : { ...rowMotion.transition, layout: SPRING_LAYOUT }
      }
    >
      {children}
    </motion.div>
  );
}

function coerceConditionValue(
  raw: string,
  declared: AutomationEventCatalogField["type"] | undefined
): JsonValue {
  if (declared === "int" || declared === "float") {
    const number = Number(raw);
    return raw.trim() && Number.isFinite(number) ? number : raw;
  }
  return raw;
}

function OnlyIfField({
  value,
  maxLength,
  placeholder,
  autoFocus,
  onChange,
  onFocus,
  onBlur,
  onClear
}: {
  value: string;
  maxLength: number;
  placeholder: string;
  autoFocus: boolean;
  onChange: (value: string) => void;
  onFocus: () => void;
  onBlur: () => void;
  onClear: () => void;
}) {
  const clear: LineEnd = {
    kind: "icon",
    node: (
      <Button
        iconOnly
        size="2xs"
        className="text-muted"
        data-reveal
        aria-label="Remove condition"
        title="Run on every event"
        onMouseDown={(event) => event.preventDefault()}
        onClick={onClear}
      >
        <X size={ICON.XS} />
      </Button>
    )
  };
  return (
    <div className={ONLY_IF_CLASS}>
      <span className="h-[var(--control-size-xs)] flex items-center">only if</span>
      <span
        className="line-field [--end-host-size:var(--control-size-xs)] [--end-host-radius:var(--r-self)] bg-[var(--state-hover-bg)] hover:bg-[var(--state-selected-bg)] transition-[background] duration-fast ease-out"
        {...CORNER.fill}
        {...endMarks(clear)}
        data-reveal-scope
      >
        <Textarea
          appearance="plain"
          className="flex-1 w-auto min-h-[var(--end-host-size)] py-0.5 pe-0 ps-2 border-0 text-ink bg-transparent hover:bg-transparent focus:bg-transparent text-[length:var(--text-label)] leading-5 resize-none [field-sizing:content] transition-[background] duration-fast ease-out placeholder:text-[color:var(--placeholder)]"
          rows={1}
          maxLength={maxLength}
          value={value}
          placeholder={placeholder}
          aria-label="Run only if"
          autoFocus={autoFocus}
          onChange={(event) => onChange(event.target.value)}
          onFocus={onFocus}
          onBlur={onBlur}
        />
        <EndSlot end={clear} part="automation-trigger-editor" />
      </span>
    </div>
  );
}

function OnlyIfAdd({ onAdd }: { onAdd: () => void }) {
  return (
    <div
      className={`${ONLY_IF_CLASS} [&>.arden-button]:col-[2/-1] [&>.arden-button]:justify-self-start`}
    >
      <Button variant="ghost" size="xs" textRole="add" onClick={onAdd}>
        Only if…
      </Button>
    </div>
  );
}
