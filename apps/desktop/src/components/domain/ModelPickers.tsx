import { useAfterFrames } from "@/lib/react/useFrames";
import { useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { emptyLineClass } from "@/components/ui/emptyLineClass";
import { Combobox } from "@base-ui/react/combobox";
import clsx from "clsx";
import { Search } from "@/components/icons";
import { Tooltip } from "@/components/ui/Tooltip";
import { SETUP_CHILD_ATTRIBUTES } from "@/components/layout/setupRowAttributes";
import { ListRow } from "@/components/ui/ListRow";
import "@/components/layout/picker-layout.css";
import { ChoiceCheck } from "@/components/ui/ChoiceCheck";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Slider } from "@/components/ui/Slider";
import { useScrollFade } from "@/components/ui/scrollFade";
import type { ModelCatalog, ModelProvider } from "@arden-hq/protocol/models";
import { OverlayLayerScope, useOverlayLayer, type LayerHandle } from "@/lib/dom/overlayStack";
import { serverModelsRemote } from "@/stores/server-lists";
import { pickModelName } from "@/components/domain/modelPickerOptions";
import { CORNER } from "@/components/layout/corners";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { type BlockEdge, PLACEMENT } from "@/lib/dom/placement";

const PICKER_POSITIONING = {
  sideOffset: 6,
  collisionPadding: 16,
  collisionAvoidance: { side: "flip", align: "shift", fallbackAxisSide: "none" }
} as const;

const PICKER_POPUP_MOTION = "model-picker__popup-motion";

const REASONING_EFFORT_LABELS: Record<string, string> = {
  none: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
  ultra: "Ultra"
};

function usePickerOverlay(
  open: boolean,
  onDismiss: () => void
): {
  popupRef: (element: HTMLDivElement | null) => void;
  popup: HTMLDivElement | null;
  overlayLayer: LayerHandle;
} {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const overlayRef = useMemo<RefObject<HTMLDivElement | null>>(
    () => ({ current: element }),
    [element]
  );
  const overlayLayer = useOverlayLayer(overlayRef, open && element !== null, onDismiss, {
    blocksInput: false
  });
  return { popupRef: setElement, popup: element, overlayLayer };
}

function useHeldSide(popup: HTMLDivElement | null): BlockEdge | undefined {
  const [held, setHeld] = useState<{ popup: HTMLDivElement; side: BlockEdge } | null>(null);
  useAfterFrames(
    () => {
      const side = popup?.dataset.side;
      if (popup && (side === PLACEMENT.top || side === PLACEMENT.bottom)) setHeld({ popup, side });
    },
    popup ? 2 : null,
    { restartOn: [popup] }
  );
  return held?.popup === popup ? held.side : undefined;
}

function useModelName(): (model: string) => string {
  const catalog = serverModelsRemote.useValue();
  return useMemo(() => (model: string) => pickModelName(model, catalog), [catalog]);
}

function reasoningEffortLabel(effort: string | null): string {
  if (effort === null) return "Model default";
  return REASONING_EFFORT_LABELS[effort] ?? `${effort.slice(0, 1).toUpperCase()}${effort.slice(1)}`;
}

function ModelCatalog({
  currentModel,
  groups,
  disabled,
  anchored,
  side,
  align,
  open: controlledOpen,
  onOpenChange,
  trigger,
  onSelectModel,
  efforts,
  currentEffort,
  onSelectEffort,
  portalContainer
}: {
  currentModel: string | null;
  groups: ReadonlyArray<ModelProvider>;
  disabled: boolean;
  anchored: boolean;
  side: "bottom" | "inline-end";
  align: "start" | "end";
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger: ReactNode;
  onSelectModel: (model: string) => void;
  efforts?: ReadonlyArray<string>;
  currentEffort?: string | null;
  onSelectEffort?: (effort: string | null) => void;
  portalContainer?: HTMLElement | null | undefined;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  const [query, setQuery] = useState("");
  const modelName = useModelName();
  const { popupRef, popup, overlayLayer } = usePickerOverlay(open, () => setOpen(false));
  const heldSide = useHeldSide(popup);
  const listRef = useRef<HTMLDivElement>(null);
  useScrollFade(listRef, open);
  const groupedModels = useMemo(
    () =>
      groups.map((group) => ({ value: group.name, items: group.models.map((model) => model.id) })),
    [groups]
  );

  return (
    <Combobox.Root
      items={groupedModels}
      itemToStringLabel={(model) => `${modelName(String(model))} ${model}`}
      value={currentModel ?? ""}
      inputValue={query}
      open={open}
      disabled={disabled}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
      onInputValueChange={setQuery}
      onValueChange={(model) => {
        if (model && model !== currentModel) onSelectModel(model);
        setQuery("");
      }}
    >
      {trigger}
      <Combobox.Portal container={portalContainer ?? undefined}>
        <OverlayLayerScope layer={overlayLayer}>
          <Combobox.Positioner
            {...PICKER_POSITIONING}
            collisionAvoidance={
              anchored && heldSide
                ? { side: "none", align: "shift", fallbackAxisSide: "none" }
                : PICKER_POSITIONING.collisionAvoidance
            }
            side={anchored && heldSide ? heldSide : side}
            align={align}
            className="model-picker__positioner"
          >
            <Combobox.Popup
              ref={popupRef}
              aria-label="Choose model"
              data-picker-layout="catalog"
              className={clsx(
                "model-picker__popup model-picker__model-menu surface-popover",
                PICKER_POPUP_MOTION
              )}
            >
              <div {...CORNER.fill} className="model-picker__search picker-layout__search">
                <Search aria-hidden />
                <Combobox.Input placeholder="Search models…" />
              </div>
              <Combobox.Empty className={emptyLineClass()}>No matches.</Combobox.Empty>
              <Combobox.List
                ref={listRef}
                className="model-picker__model-list picker-layout__results"
              >
                {(group: { value: string; items: string[] }) => (
                  <Combobox.Group
                    key={group.value}
                    items={group.items}
                    className="model-picker__group"
                  >
                    {groups.length > 1 && (
                      <Combobox.GroupLabel className="picker-layout__heading">
                        {group.value}
                      </Combobox.GroupLabel>
                    )}
                    <Combobox.Collection>
                      {(model: string) => (
                        <Combobox.Item
                          key={model}
                          value={model}
                          render={(props, state) => (
                            <Tooltip label={model}>
                              <ListRow
                                {...props}
                                interactive
                                selected={state.selected}
                                highlighted={state.highlighted}
                                label={modelName(model)}
                                end={{
                                  kind: "value",
                                  node: (
                                    <Combobox.ItemIndicator>
                                      <ChoiceCheck />
                                    </Combobox.ItemIndicator>
                                  )
                                }}
                              />
                            </Tooltip>
                          )}
                        />
                      )}
                    </Combobox.Collection>
                  </Combobox.Group>
                )}
              </Combobox.List>

              {efforts !== undefined && efforts.length > 1 && onSelectEffort && (
                <EffortScale
                  efforts={efforts}
                  effort={currentEffort ?? null}
                  onSelect={onSelectEffort}
                />
              )}
            </Combobox.Popup>
          </Combobox.Positioner>
        </OverlayLayerScope>
      </Combobox.Portal>
    </Combobox.Root>
  );
}

function SizedLane({
  options,
  value,
  className,
  children
}: {
  options: readonly string[];
  value: string;
  className?: string;
  children: ReactNode;
}) {
  const [widths, setWidths] = useState<Record<string, number>>({});
  const sizers = useRef(new Map<string, HTMLSpanElement>());

  useAfterLayout(() => {
    const measured: Record<string, number> = {};
    for (const [option, node] of sizers.current)
      measured[option] = Math.ceil(node.getBoundingClientRect().width);
    setWidths((previous) => {
      const same = options.every((option) => previous[option] === measured[option]);
      return same ? previous : measured;
    });
  }, [options]);

  const width = widths[value];

  return (
    <span
      className={clsx("model-picker__lane", className)}
      style={width === undefined ? undefined : { width }}
    >
      <span className="model-picker__lane-live">{children}</span>
      <span aria-hidden className="model-picker__lane-sizers">
        {options.map((option) => (
          <span
            key={option}
            ref={(node) => {
              if (node) sizers.current.set(option, node);
              else sizers.current.delete(option);
            }}
          >
            {option}
          </span>
        ))}
      </span>
    </span>
  );
}

function EffortScale({
  efforts,
  effort,
  onSelect
}: {
  efforts: ReadonlyArray<string>;
  effort: string | null;
  onSelect: (effort: string | null) => void;
}) {
  const stops = useMemo(() => efforts.map(reasoningEffortLabel), [efforts]);
  const laneOptions = useMemo(() => [...stops, reasoningEffortLabel(null)], [stops]);
  const index = Math.max(0, efforts.indexOf(effort ?? ""));
  const unset = effort === null;

  return (
    <div className="composer-effort" data-unset={unset ? "" : undefined}>
      <div className="composer-effort__head">
        <span className="composer-effort__name">Effort</span>
        <SizedLane
          options={laneOptions}
          value={reasoningEffortLabel(effort)}
          className="composer-effort__level"
        >
          <BlurSwap swapKey={reasoningEffortLabel(effort)} pace="considered">
            {reasoningEffortLabel(effort)}
          </BlurSwap>
        </SizedLane>
        <button
          type="button"
          className="composer-effort__reset"
          {...CORNER.fill}
          hidden={unset}
          onClick={() => onSelect(null)}
        >
          Reset
        </button>
      </div>
      <div className="composer-effort__scale" onKeyDown={(event) => event.stopPropagation()}>
        <Slider
          label="Reasoning effort"
          stops={stops}
          readout="caller"
          value={index}
          onChange={(next) => onSelect(efforts[next] ?? null)}
        />
      </div>
    </div>
  );
}

export function ModelPicker(props: ModelPickerProps): React.JSX.Element {
  const {
    currentModel,
    currentEffort,
    efforts,
    groups,
    disabled,
    side,
    label,
    portalContainer,
    onSelectModel,
    onSelectEffort
  } = props;
  const hasEfforts = efforts.length > 1;
  const modelName = useModelName();

  const pillText = label ?? (currentModel ? modelName(currentModel) : "Choose model");
  const ariaLabel = hasEfforts
    ? `Model ${currentModel ?? "not chosen"}, effort ${reasoningEffortLabel(currentEffort)}`
    : `Model ${currentModel ?? "not chosen"}`;

  return (
    <ModelCatalog
      currentModel={currentModel}
      groups={groups}
      disabled={disabled}
      anchored={side === MODEL_PICKER_PROPS_SIDE.bottom}
      side="bottom"
      align="end"
      efforts={efforts}
      currentEffort={currentEffort}
      onSelectEffort={onSelectEffort}
      onSelectModel={onSelectModel}
      portalContainer={portalContainer}
      trigger={
        props.appearance === MODEL_PICKER_APPEARANCE.setup ? (
          <Combobox.Trigger
            {...SETUP_CHILD_ATTRIBUTES}
            data-appearance="row"
            title={currentModel ?? undefined}
            aria-label={ariaLabel}
          >
            {props.renderTrigger({
              name: pillText,
              effort:
                hasEfforts && currentEffort !== null ? reasoningEffortLabel(currentEffort) : null
            })}
          </Combobox.Trigger>
        ) : (
          <Combobox.Trigger
            className="composer-model-trigger"
            data-appearance={props.appearance}
            title={currentModel ?? undefined}
            aria-label={ariaLabel}
          >
            <BlurSwap swapKey={pillText} pace="considered" className="composer-model-trigger__name">
              {pillText}
            </BlurSwap>
            {hasEfforts && currentEffort !== null && (
              <SizedLane
                options={efforts.map(reasoningEffortLabel)}
                value={reasoningEffortLabel(currentEffort)}
                className="composer-model-trigger__effort"
              >
                <BlurSwap swapKey={currentEffort} pace="considered">
                  {reasoningEffortLabel(currentEffort)}
                </BlurSwap>
              </SizedLane>
            )}
          </Combobox.Trigger>
        )
      }
    />
  );
}

const MODEL_PICKER_APPEARANCE = { field: "field", setup: "setup" } as const;

type ModelPickerLook =
  | { appearance: typeof MODEL_PICKER_APPEARANCE.field }
  | {
      appearance: typeof MODEL_PICKER_APPEARANCE.setup;
      renderTrigger: (text: { name: string; effort: string | null }) => ReactNode;
    };

type ModelPickerProps = ModelPickerLook & {
  currentModel: string | null;
  currentEffort: string | null;
  efforts: ReadonlyArray<string>;
  groups: ReadonlyArray<ModelProvider>;
  disabled: boolean;
  side: ModelPickerPropsSide;
  label?: string;
  portalContainer?: HTMLElement | null;
  onSelectModel: (model: string) => void;
  onSelectEffort: (effort: string | null) => void;
};

const MODEL_PICKER_PROPS_SIDE = { bottom: "bottom" } as const;
type ModelPickerPropsSide = (typeof MODEL_PICKER_PROPS_SIDE)[keyof typeof MODEL_PICKER_PROPS_SIDE];
