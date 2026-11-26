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
import { EndSlot } from "@/components/ui/EndSlot";
import { endMarks, type LineEnd } from "@/components/ui/lineEnd";
import { Textarea } from "@/components/ui/Textarea";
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
  type Schedule,
  KEPT_CONDITION_KIND
} from "@/domain/automation/triggerSchedule";
import { fieldsForEvent } from "@/hooks/useEventCatalog";
import { OP_LABELS } from "@/api/eventCatalog";
import { ICON } from "@/lib/theme/icons";
import { arrivingRowMotion, reducedRowMotion } from "@/lib/motion/rowMotion";
import { EXIT_FAST, MOTION, ROW_EXIT, SPRING_LAYOUT } from "@/lib/motion/tokens";
import { Badge } from "@/components/ui/Badge";
import { CORNER } from "@/components/layout/corners";
import {
  AUTOMATION_CATALOG_FIELD_TYPE,
  AUTOMATION_CONDITION_OPERATOR,
  AUTOMATION_EVENT_TYPE
} from "@/lib/protocolValues/automations";

const BOOLEAN_TEXT = { true: "true", false: "false" } as const;
type BooleanText = (typeof BOOLEAN_TEXT)[keyof typeof BOOLEAN_TEXT];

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
      <div className="automation-trigger-editor">
        {schedule.event === AUTOMATION_EVENT_TYPE.eventApproaching && (
          <LeadRow schedule={schedule} onChange={onChange} />
        )}
        {schedule.mcpEvent !== undefined && <AppEventRow schedule={schedule} />}
        <RunOnlyIfField schedule={schedule} old={runOnlyIf.old} onChange={onChange} />
      </div>
    );
  }

  return (
    <div className="automation-trigger-editor">
      <EventHeading schedule={schedule} onChange={onChange} />
      {entry === undefined ? (
        <p className="automation-trigger-editor__sentence" role="status">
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
  if (schedule.event === AUTOMATION_EVENT_TYPE.eventApproaching) {
    return <LeadRow schedule={schedule} onChange={onChange} />;
  }
  if (schedule.mcpEvent !== undefined) return <AppEventRow schedule={schedule} />;
  return (
    <div className="automation-trigger-editor__row">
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
    <div className="automation-trigger-editor__row">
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
    <div className="automation-trigger-editor__row">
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
  const clear: LineEnd = {
    kind: "icon",
    node: (
      <Button
        iconOnly
        size="2xs"
        className="automation-trigger-editor__only-if-clear"
        data-reveal
        aria-label="Remove condition"
        title="Run on every event"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          setOpen(false);
          setAdded(false);
          onChange({ runOnlyIf: "" });
        }}
      >
        <X size={ICON.XS} />
      </Button>
    )
  };
  return (
    <div className="automation-trigger-editor__only-when" role="group" aria-label="Run only if">
      {filtered ? (
        <div className="automation-trigger-editor__only-if">
          <span>only if</span>
          <span
            className="automation-trigger-editor__only-if-token line-field"
            {...CORNER.fill}
            {...endMarks(clear)}
            data-reveal-scope
          >
            <Textarea
              className="automation-trigger-editor__run-only-if"
              rows={1}
              maxLength={RUN_ONLY_IF_MAX}
              value={schedule.runOnlyIf}
              placeholder={`Describe which ${each} counts`}
              aria-label="Run only if"
              autoFocus={added}
              onChange={(event) => onChange({ runOnlyIf: event.target.value })}
              onFocus={() => setOpen(true)}
              onBlur={() => {
                setAdded(false);
                if (schedule.runOnlyIf.trim() === "") setOpen(false);
              }}
            />
            <EndSlot end={clear} part="automation-trigger-editor" />
          </span>
        </div>
      ) : (
        <div className="automation-trigger-editor__only-if">
          <Button
            variant="ghost"
            size="xs"
            textRole="add"
            onClick={() => {
              setOpen(true);
              setAdded(true);
            }}
          >
            Only if…
          </Button>
        </div>
      )}
      {hasOldCondition(schedule) && (
        <>
          <span className="automation-trigger-editor__label">
            And
            <Badge tone="accent" shape="rounded" className="ml-1.5">
              Old condition
            </Badge>
          </span>
          {old !== undefined && <p className="automation-trigger-editor__sentence">{old.words}</p>}
          <div className="automation-trigger-editor__actions">
            {kept !== undefined && (
              <Button
                size="sm"
                variant="secondary"
                disabled={kept.kind !== KEPT_CONDITION_KIND.sentence}
                title={keptTitle(kept)}
                onClick={() => {
                  if (kept.kind !== KEPT_CONDITION_KIND.sentence) return;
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
    case KEPT_CONDITION_KIND.sentence:
      return undefined;
    case KEPT_CONDITION_KIND.unreadable:
      return "Some of its fields have no words";
    case KEPT_CONDITION_KIND.tooLong:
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
        <p className="automation-trigger-editor__sentence">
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
    operand: givenOperand(first.type === AUTOMATION_CATALOG_FIELD_TYPE.bool ? false : "")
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
        <div className="automation-trigger-editor__conditions">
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
                      const emptyValue =
                        nextField.type === AUTOMATION_CATALOG_FIELD_TYPE.bool ? false : "";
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
                    className="automation-trigger-editor__condition-field"
                  />
                  <Select
                    value={row.op}
                    onChange={(op) => update(index, { op })}
                    options={operators.map((operator) => ({
                      value: operator,
                      label: OP_LABELS[operator]
                    }))}
                    aria-label="Comparison"
                    className="automation-trigger-editor__condition-op"
                  />
                  <Button
                    iconOnly
                    size="xs"
                    className="automation-trigger-editor__condition-remove"
                    aria-label={`Remove condition ${index + 1}`}
                    title="Remove condition"
                    onClick={() => removeAt(index)}
                  >
                    <X size={ICON.SM} />
                  </Button>
                  {row.op !== AUTOMATION_CONDITION_OPERATOR.exists &&
                    (field?.type === AUTOMATION_CATALOG_FIELD_TYPE.bool ? (
                      <Select
                        value={typeof shown === "boolean" ? (`${shown}` as const) : ""}
                        onChange={(value: BooleanText) =>
                          update(index, { operand: givenOperand(value === BOOLEAN_TEXT.true) })
                        }
                        options={[
                          { value: BOOLEAN_TEXT.true, label: "True" },
                          { value: BOOLEAN_TEXT.false, label: "False" }
                        ]}
                        aria-label="Value"
                        className="automation-trigger-editor__condition-value"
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
                        className="automation-trigger-editor__condition-value"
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
      <p className="automation-trigger-editor__sentence">
        {rows.length > 0
          ? "Runs only when every condition matches."
          : `No conditions: runs for every ${AUTOMATION_EVENTS[event].each}.`}
      </p>
    </OnlyWhen>
  );
}

function OnlyWhen({ children }: { children: ReactNode }): JSX.Element {
  return (
    <div className="automation-trigger-editor__only-when" role="group" aria-label="Only when">
      <span className="automation-trigger-editor__label">Only when</span>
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
      className="automation-trigger-editor__condition"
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
  if (
    declared === AUTOMATION_CATALOG_FIELD_TYPE.int ||
    declared === AUTOMATION_CATALOG_FIELD_TYPE.float
  ) {
    const number = Number(raw);
    return raw.trim() && Number.isFinite(number) ? number : raw;
  }
  return raw;
}
