import { Button } from "@/components/ui/Button";
import { useStateField, type ComponentRenderer } from "@openuidev/react-lang";
import { useControlsOff } from "@/features/chat/answer-ui/blockHost";
import type { PartProps } from "@arden-hq/answer-ui";
import { ChoiceCard, ChoiceCardGroup } from "@/components/ui/ChoiceCard";
import { Slider } from "@/components/ui/Slider";
import { type SliderUnit } from "@/components/ui/sliderGeometry";
import { SwitchControl } from "@/components/ui/SwitchControl";
import { ListRow } from "@/components/ui/ListRow";
import { Card } from "@/components/layout/Layout";
import { RowList, type RowListColumn } from "@/components/layout/RowList";
import { Text } from "@/components/layout/Text";
import { createTabs } from "@/components/ui/Tabs";
import { BlockStack, Figure } from "@/features/chat/answer-ui/partKit";
import { asNumber } from "@/features/chat/answer-ui/rows";

export const StackPart: ComponentRenderer<PartProps<"Stack">> = ({ props, renderNode }) => (
  <BlockStack
    direction={props.direction}
    gap={props.gap}
    nodes={props.children}
    renderNode={renderNode}
  />
);

export const ChildPart: ComponentRenderer<unknown> = () => null;

const { Tabs: SegmentedTabs, Tab: SegmentedTab } = createTabs<string>();

const AU_FIELD =
  "grid items-center gap-3 min-h-[var(--control-size-md)] [&>[role=tablist]]:justify-self-start";
const AU_FIELD_LABELED = `${AU_FIELD} grid-cols-[var(--au-field-label-track)_minmax(0,1fr)]`;
const AU_FIELD_LABEL = "[font:var(--type-label)] text-ink-soft";
const AU_STEPPER_BTN =
  "appearance-none border-0 w-[var(--control-size-sm)] h-[calc(var(--control-size-sm)-var(--space-1))] rounded-control bg-[light-dark(var(--panel),var(--control-bg))] shadow-[var(--control-shadow)] text-ink [font:var(--type-label)] text-lede cursor-default transition-[transform,opacity] duration-[var(--motion-snap)] ease-[var(--smooth-out)] active:scale-[var(--press-scale)] disabled:cursor-default";

export const SegmentedPart: ComponentRenderer<PartProps<"Segmented">> = ({ props }) => {
  const field = useStateField(props.name, props.value);
  const off = useControlsOff();
  const items = props.options.map((o) => o.props);
  const current = String(field.value ?? items[0]?.value ?? "");
  return (
    <div className={props.label ? AU_FIELD_LABELED : `${AU_FIELD} grid-cols-[minmax(0,1fr)]`}>
      {props.label ? <span className={AU_FIELD_LABEL}>{props.label}</span> : null}
      <SegmentedTabs
        value={current}
        onChange={(next) => {
          if (!off) field.setValue(next);
        }}
        variant="segmented"
        size="sm"
        label={props.name}
      >
        {items.map((o) => (
          <SegmentedTab key={o.value} value={o.value} disabled={off}>
            {o.label}
          </SegmentedTab>
        ))}
      </SegmentedTabs>
    </div>
  );
};

const NAMED_UNIT: ReadonlyMap<string, SliderUnit> = new Map<string, SliderUnit>([
  ["percent", "percent"],
  ["count", "count"]
]);

const unitOf = (unit: string | undefined): SliderUnit =>
  !unit ? "count" : (NAMED_UNIT.get(unit) ?? { spelled: unit });

export const SliderPart: ComponentRenderer<PartProps<"Slider">> = ({ props }) => {
  const field = useStateField(props.label, props.value);
  const off = useControlsOff();
  const value = asNumber(field.value ?? props.min);
  return (
    <div className={`au-field ${AU_FIELD_LABELED}`}>
      <span className={AU_FIELD_LABEL}>{props.label}</span>
      {props.stops && props.stops.length > 1 ? (
        <Slider
          label={props.label}
          stops={props.stops}
          value={value}
          disabled={off}
          onChange={(next) => field.setValue(next)}
        />
      ) : (
        <Slider
          label={props.label}
          min={props.min}
          max={props.max}
          step={props.step ?? 1}
          unit={unitOf(props.unit)}
          value={value}
          disabled={off}
          onChange={(next) => field.setValue(next)}
        />
      )}
    </div>
  );
};

export const SwitchPart: ComponentRenderer<PartProps<"Switch">> = ({ props }) => {
  const field = useStateField(props.label, props.value);
  const off = useControlsOff();
  return (
    <label className="flex items-center justify-between gap-3 min-h-[var(--control-size-md)] cursor-default">
      <span className="flex flex-col min-w-0">
        <span className={AU_FIELD_LABEL}>{props.label}</span>
        {props.hint ? (
          <span className="[font:var(--type-meta)] text-muted">{props.hint}</span>
        ) : null}
      </span>
      <SwitchControl
        checked={field.value === true}
        disabled={off}
        aria-label={props.label}
        onChange={(next) => field.setValue(next)}
      />
    </label>
  );
};

export const StepperPart: ComponentRenderer<PartProps<"Stepper">> = ({ props }) => {
  const field = useStateField(props.label, props.value);
  const off = useControlsOff();
  const n = asNumber(field.value ?? props.min);
  const set = (next: number) => field.setValue(Math.min(props.max, Math.max(props.min, next)));
  const noun = props.label.toLowerCase();
  return (
    <div className={AU_FIELD_LABELED}>
      <span className={AU_FIELD_LABEL}>{props.label}</span>
      <span
        className="inline-flex items-center gap-1 justify-self-start"
        data-plate="tray"
        data-tone="tint"
      >
        <Button
          variant="bare"
          className={AU_STEPPER_BTN}
          aria-label={`Fewer ${noun}`}
          disabled={off || n <= props.min}
          onClick={() => set(n - 1)}
        >
          −
        </Button>
        <span className="min-w-6 text-center [font:var(--type-label)] font-semibold text-ink tabular-nums">
          {n}
        </span>
        <Button
          variant="bare"
          className={AU_STEPPER_BTN}
          aria-label={`More ${noun}`}
          disabled={off || n >= props.max}
          onClick={() => set(n + 1)}
        >
          +
        </Button>
      </span>
    </div>
  );
};

export const RowPart: ComponentRenderer<PartProps<"Row">> = ({ props }) => {
  const field = useStateField(props.title, props.value);
  const off = useControlsOff();
  const kept = field.isReactive ? field.value === true : undefined;
  return (
    <ListRow
      label={
        kept === false ? (
          <Text as="span" size="label" tone="muted">
            <s>{props.title}</s>
          </Text>
        ) : (
          props.title
        )
      }
      detail={props.detail}
      cell={
        typeof props.amount === "number" ? (
          <Text as="span" size="meta" tone={kept === false ? "muted" : "soft"}>
            <Figure value={props.amount} format="usd" />
          </Text>
        ) : null
      }
      end={
        kept === undefined
          ? undefined
          : {
              kind: "switch",
              node: (
                <SwitchControl
                  checked={kept}
                  disabled={off}
                  aria-label={`Keep ${props.title}`}
                  onChange={(next) => field.setValue(next)}
                />
              )
            }
      }
    />
  );
};

const ANSWER_ROW_COLUMNS: readonly RowListColumn[] = [
  { slot: "body", size: "fill" },
  { slot: "cell", size: "content" },
  { slot: "end", size: "content" }
];

export const ListPart: ComponentRenderer<PartProps<"List">> = ({ props, renderNode }) => (
  <Card kind="rows">
    <RowList columns={ANSWER_ROW_COLUMNS} ruled>
      {renderNode(props.rows)}
    </RowList>
  </Card>
);

export const ChecklistPart: ComponentRenderer<PartProps<"Checklist">> = ({ props }) => {
  const field = useStateField(props.name, props.value);
  const off = useControlsOff();
  const done = Array.isArray(field.value) ? field.value : [];
  const items = props.items.map((i) => i.props);
  const toggle = (id: string) =>
    field.setValue(done.includes(id) ? done.filter((d) => d !== id) : [...done, id]);
  return (
    <ChoiceCardGroup
      presentation="checklist"
      title={props.title ?? ""}
      checkedCount={done.length}
      totalCount={items.length}
    >
      {items.map((i) => (
        <ChoiceCard
          key={i.value}
          presentation="checklist"
          checked={done.includes(i.value)}
          disabled={off}
          title={i.title}
          detail={i.body}
          time={i.time}
          onClick={() => toggle(i.value)}
        />
      ))}
    </ChoiceCardGroup>
  );
};
