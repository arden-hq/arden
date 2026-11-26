import { Button } from "@/components/ui/Button";
import { useStateField, type ComponentRenderer } from "@openuidev/react-lang";
import { useControlsOff } from "@/features/chat/answer-ui/blockHost";
import type { PartProps } from "@arden-hq/answer-ui";
import { ChoiceCard } from "@/components/ui/ChoiceCard";
import { CHOICE_KIND } from "@/components/ui/ChoiceCardValues";
import { Slider } from "@/components/ui/Slider";
import { SLIDER_UNIT, type SliderUnit } from "@/components/ui/sliderGeometry";
import { SwitchControl } from "@/components/ui/SwitchControl";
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

export const SegmentedPart: ComponentRenderer<PartProps<"Segmented">> = ({ props }) => {
  const field = useStateField(props.name, props.value);
  const off = useControlsOff();
  const items = props.options.map((o) => o.props);
  const current = String(field.value ?? items[0]?.value ?? "");
  return (
    <div className="au-field">
      {props.label ? <span className="au-field__label">{props.label}</span> : null}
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
  [SLIDER_UNIT.percent, SLIDER_UNIT.percent],
  [SLIDER_UNIT.count, SLIDER_UNIT.count]
]);

const unitOf = (unit: string | undefined): SliderUnit =>
  !unit ? SLIDER_UNIT.count : (NAMED_UNIT.get(unit) ?? { spelled: unit });

export const SliderPart: ComponentRenderer<PartProps<"Slider">> = ({ props }) => {
  const field = useStateField(props.label, props.value);
  const off = useControlsOff();
  const value = asNumber(field.value ?? props.min);
  return (
    <div className="au-field au-field--slider">
      <span className="au-field__label">{props.label}</span>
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
    <label className="au-switch">
      <span className="au-switch__text">
        <span className="au-switch__label">{props.label}</span>
        {props.hint ? <span className="au-switch__hint">{props.hint}</span> : null}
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
    <div className="au-field">
      <span className="au-field__label">{props.label}</span>
      <span className="au-stepper">
        <Button
          variant="bare"
          className="au-stepper__btn"
          aria-label={`Fewer ${noun}`}
          disabled={off || n <= props.min}
          onClick={() => set(n - 1)}
        >
          −
        </Button>
        <span className="au-stepper__value tabular-nums">{n}</span>
        <Button
          variant="bare"
          className="au-stepper__btn"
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
    <div className="au-row" data-off={kept === false ? "" : undefined}>
      <span className="au-row__text">
        <span className="au-row__title">{props.title}</span>
        {props.detail ? <span className="au-row__detail">{props.detail}</span> : null}
      </span>
      {typeof props.amount === "number" ? (
        <span className="au-row__amount">
          <Figure value={props.amount} format="usd" />
        </span>
      ) : null}
      {kept === undefined ? null : (
        <SwitchControl
          checked={kept}
          disabled={off}
          aria-label={`Keep ${props.title}`}
          onChange={(next) => field.setValue(next)}
        />
      )}
    </div>
  );
};

export const ListPart: ComponentRenderer<PartProps<"List">> = ({ props, renderNode }) => (
  <div className="au-list">{renderNode(props.rows)}</div>
);

export const ChecklistPart: ComponentRenderer<PartProps<"Checklist">> = ({ props }) => {
  const field = useStateField(props.name, props.value);
  const off = useControlsOff();
  const done = Array.isArray(field.value) ? field.value : [];
  const items = props.items.map((i) => i.props);
  const toggle = (id: string) =>
    field.setValue(done.includes(id) ? done.filter((d) => d !== id) : [...done, id]);
  return (
    <div className="au-checklist">
      <div className="au-checklist__head">
        <span className="au-checklist__title">{props.title ?? ""}</span>
        <span className="au-checklist__count">
          {done.length} of {items.length}
        </span>
      </div>
      {items.map((i) => {
        const on = done.includes(i.value);
        return (
          <ChoiceCard
            key={i.value}
            kind={CHOICE_KIND.checkbox}
            checked={on}
            className="au-check"
            disabled={off}
            onClick={() => toggle(i.value)}
          >
            <span className="au-check__box" aria-hidden />
            {i.time ? <span className="au-check__time">{i.time}</span> : null}
            <span className="au-check__text">
              <span className="au-check__title">{i.title}</span>
              {i.body ? <span className="au-check__body">{i.body}</span> : null}
            </span>
          </ChoiceCard>
        );
      })}
    </div>
  );
};
