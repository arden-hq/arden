import { useAfterFrames } from "@/lib/react/useFrames";
import { useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { emptyLineClass } from "@/components/ui/emptyLineClass";
import { Combobox } from "@base-ui/react/combobox";
import clsx from "clsx";
import { Search } from "@/components/icons";
import { Tooltip } from "@/components/ui/Tooltip";
import { SetupRow } from "@/components/layout/SetupRows";
import { ListRow } from "@/components/ui/ListRow";
import "@/components/layout/picker-layout.css";
import { ChoiceCheck } from "@/components/ui/ChoiceCheck";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Slider } from "@/components/ui/Slider";
import { createTabs } from "@/components/ui/Tabs";
import { useScrollFade } from "@/components/ui/scrollFade";
import {
  SERVICE_TIER,
  type ElevatedServiceTier,
  type ModelCatalog,
  type ModelProvider,
  type ServiceTier
} from "@arden-hq/protocol/models";
import { OverlayLayerScope, useOverlayLayer, type LayerHandle } from "@/lib/dom/overlayStack";
import { serverModelsRemote } from "@/stores/server-lists";
import { pickModelName } from "@/components/domain/modelPickerOptions";
import { reasoningEffortLabel, serviceTierLabel } from "@/lib/models/modelNames";
import { CORNER } from "@/components/layout/corners";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { type BlockEdge } from "@/lib/dom/placement";

const { Tabs: SpeedTabs } = createTabs<ServiceTier>();

const PICKER_POSITIONING = {
  sideOffset: 6,
  collisionPadding: 16,
  collisionAvoidance: { side: "flip", align: "shift", fallbackAxisSide: "none" }
} as const;

const PICKER_POPUP_MOTION = "model-picker__popup-motion";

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
      if (popup && (side === "top" || side === "bottom")) setHeld({ popup, side });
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
  speeds,
  currentSpeed,
  onSelectSpeed,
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
  speeds?: ReadonlyArray<ServiceTier> | undefined;
  currentSpeed?: ElevatedServiceTier | null | undefined;
  onSelectSpeed?: ((tier: ElevatedServiceTier | null) => void) | undefined;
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
            className="z-[var(--z-nested)] outline-none"
          >
            <Combobox.Popup
              ref={popupRef}
              aria-label="Choose model"
              data-picker-layout="catalog"
              className={clsx(
                "model-picker__popup surface-popover max-h-[var(--available-height)] overflow-hidden text-ink outline-none",
                PICKER_POPUP_MOTION
              )}
            >
              <div
                {...CORNER.fill}
                className="flex-none min-w-0 min-h-[var(--control-size-lg)] px-3 grid grid-cols-[var(--icon-size)_minmax(0,1fr)] items-center gap-2 border border-[color:var(--field-ring)] text-muted bg-[var(--field-bg)] shadow-[var(--field-shadow)] transition-[border-color,box-shadow,background] duration-[var(--motion-base)] ease-[var(--smooth-out)] hover:not-focus-within:border-[color:var(--field-ring-hover)] focus-within:border-[color:var(--field-ring-focus)] focus-within:shadow-[var(--field-shadow),var(--field-halo)] [&>svg]:size-[var(--icon-size)] [&_input]:w-full [&_input]:min-w-0 [&_input]:h-full [&_input]:p-0 [&_input]:border-0 [&_input]:text-ink [&_input]:bg-transparent [&_input]:outline-none [&_input]:text-[length:var(--text-label)] [&_input::placeholder]:text-placeholder"
              >
                <Search aria-hidden />
                <Combobox.Input placeholder="Search models…" />
              </div>
              <Combobox.Empty className={emptyLineClass()}>No matches.</Combobox.Empty>
              <Combobox.List ref={listRef} className="picker-layout__results max-h-50">
                {(group: { value: string; items: string[] }) => (
                  <Combobox.Group
                    key={group.value}
                    items={group.items}
                    className="flex flex-col gap-y-[var(--list-gap)] not-last:pb-[var(--picker-gap)]"
                  >
                    {groups.length > 1 && (
                      <Combobox.GroupLabel className="block pt-2 px-[var(--picker-row-inset)] pb-1 text-muted type-[var(--weight-semibold)_var(--text-metadata)/1_var(--sans)] select-none">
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
              {speeds !== undefined && speeds.length > 1 && onSelectSpeed && (
                <SpeedControl
                  speeds={speeds}
                  speed={currentSpeed ?? null}
                  onSelect={onSelectSpeed}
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
      className={clsx(
        "relative inline-flex items-center overflow-clip [overflow-clip-margin:2px] transition-[width] duration-[var(--motion-sheet)] ease-[var(--smooth-out)]",
        className
      )}
      style={width === undefined ? undefined : { width }}
    >
      <span className="inline-flex items-center whitespace-nowrap">{children}</span>
      <span
        aria-hidden
        className="absolute top-0 left-0 invisible pointer-events-none whitespace-nowrap"
      >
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
    <div
      className="relative mt-[var(--picker-gap)] pt-2.5 grid gap-[var(--picker-gap)] before:content-[''] before:absolute before:top-0 before:inset-x-[var(--picker-row-inset)] before:h-[var(--border-width)] before:bg-line before:pointer-events-none"
      data-unset={unset ? "" : undefined}
    >
      <div className="min-h-[var(--control-size-sm)] py-0 ps-[var(--picker-row-inset)] pe-1 flex items-center gap-1.5">
        <span className="flex-none text-ink-soft type-[var(--weight-regular)_var(--text-label)/1_var(--sans)]">
          Effort
        </span>
        <SizedLane
          options={laneOptions}
          value={reasoningEffortLabel(effort)}
          className={`min-w-0 whitespace-nowrap type-[var(--weight-medium)_var(--text-label)/1_var(--sans)] ${
            unset
              ? "text-[color-mix(in_oklab,var(--muted)_62%,transparent)] font-normal"
              : "text-ink"
          }`}
        >
          <BlurSwap swapKey={reasoningEffortLabel(effort)} pace="considered">
            {reasoningEffortLabel(effort)}
          </BlurSwap>
        </SizedLane>
        <button
          type="button"
          className="ms-auto flex-none py-1 px-1.5 border-0 text-muted bg-transparent type-[var(--weight-regular)_var(--text-label)/1_var(--sans)] cursor-default transition-[color,background] duration-[var(--motion-snap)] ease-[var(--smooth-out)] hover:text-ink hover:bg-[var(--state-hover-bg)]"
          {...CORNER.fill}
          hidden={unset}
          onClick={() => onSelect(null)}
        >
          Reset
        </button>
      </div>
      <div className="flex justify-center" onKeyDown={(event) => event.stopPropagation()}>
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

function SpeedControl({
  speeds,
  speed,
  onSelect
}: {
  speeds: ReadonlyArray<ServiceTier>;
  speed: ElevatedServiceTier | null;
  onSelect: (tier: ElevatedServiceTier | null) => void;
}) {
  const options = useMemo(
    () => speeds.map((tier) => ({ value: tier, label: serviceTierLabel(tier) })),
    [speeds]
  );
  const active: ServiceTier = speed ?? SERVICE_TIER.standard;

  return (
    <div className="relative mt-[var(--picker-gap)] pt-2.5 grid gap-[var(--picker-gap)] before:content-[''] before:absolute before:top-0 before:inset-x-[var(--picker-row-inset)] before:h-[var(--border-width)] before:bg-line before:pointer-events-none">
      <div className="min-h-[var(--control-size-sm)] py-0 px-[var(--picker-row-inset)] flex items-center">
        <span className="flex-none text-ink-soft type-[var(--weight-regular)_var(--text-label)/1_var(--sans)]">
          Speed
        </span>
      </div>
      <div
        className="px-[var(--picker-row-inset)] pb-1"
        onKeyDown={(event) => event.stopPropagation()}
      >
        <SpeedTabs
          variant="segmented"
          size="sm"
          fill
          label="Speed"
          value={active}
          options={options}
          onChange={(next) => onSelect(next === SERVICE_TIER.standard ? null : next)}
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
    speeds = [],
    currentSpeed = null,
    groups,
    disabled,
    side,
    label,
    portalContainer,
    onSelectModel,
    onSelectEffort,
    onSelectSpeed
  } = props;
  const hasEfforts = efforts.length > 1;
  const hasSpeeds = speeds.length > 1;
  const modelName = useModelName();

  const pillText = label ?? (currentModel ? modelName(currentModel) : "Choose model");
  const ariaParts = [`Model ${currentModel ?? "not chosen"}`];
  if (hasEfforts) ariaParts.push(`effort ${reasoningEffortLabel(currentEffort)}`);
  if (hasSpeeds && currentSpeed !== null) ariaParts.push(`speed ${serviceTierLabel(currentSpeed)}`);
  const ariaLabel = ariaParts.join(", ");

  return (
    <ModelCatalog
      currentModel={currentModel}
      groups={groups}
      disabled={disabled}
      anchored={side === "bottom"}
      side="bottom"
      align="end"
      efforts={efforts}
      currentEffort={currentEffort}
      onSelectEffort={onSelectEffort}
      speeds={speeds}
      currentSpeed={currentSpeed}
      onSelectSpeed={onSelectSpeed}
      onSelectModel={onSelectModel}
      portalContainer={portalContainer}
      trigger={
        props.appearance === "setup" ? (
          <Combobox.Trigger
            render={(triggerProps) => (
              <SetupRow
                {...triggerProps}
                as="button"
                role="child"
                data-appearance="row"
                title={currentModel ?? undefined}
                aria-label={ariaLabel}
              >
                {props.renderTrigger({
                  name: pillText,
                  effort:
                    hasEfforts && currentEffort !== null
                      ? reasoningEffortLabel(currentEffort)
                      : null,
                  speed: hasSpeeds && currentSpeed !== null ? serviceTierLabel(currentSpeed) : null
                })}
              </SetupRow>
            )}
          />
        ) : (
          <Combobox.Trigger
            className="h-[var(--control-size-sm)] min-w-0 px-2.5 inline-flex items-center gap-1.5 border-0 rounded-control text-ink type-label outline-none bg-[var(--control-bg)] shadow-[var(--control-shadow)] transition-[background,transform,box-shadow] duration-[var(--motion-snap)] ease-[var(--smooth-out)] data-[popup-open]:bg-[var(--control-hover-bg)] hover:not-focus-visible:bg-[var(--control-hover-bg)] active:scale-[var(--press-scale)] focus-visible:shadow-[var(--control-shadow),var(--focus-ring)]"
            data-appearance={props.appearance}
            title={currentModel ?? undefined}
            aria-label={ariaLabel}
          >
            <BlurSwap swapKey={pillText} pace="considered" className="flex-1 min-w-0 truncate">
              {pillText}
            </BlurSwap>
            {hasEfforts && currentEffort !== null && (
              <SizedLane
                options={efforts.map(reasoningEffortLabel)}
                value={reasoningEffortLabel(currentEffort)}
                className="flex-none text-muted whitespace-nowrap"
              >
                <BlurSwap swapKey={currentEffort} pace="considered">
                  {reasoningEffortLabel(currentEffort)}
                </BlurSwap>
              </SizedLane>
            )}
            {hasSpeeds && currentSpeed !== null && (
              <SizedLane
                options={speeds.map(serviceTierLabel)}
                value={serviceTierLabel(currentSpeed)}
                className="flex-none text-muted whitespace-nowrap"
              >
                <BlurSwap swapKey={currentSpeed} pace="considered">
                  {serviceTierLabel(currentSpeed)}
                </BlurSwap>
              </SizedLane>
            )}
          </Combobox.Trigger>
        )
      }
    />
  );
}

type ModelPickerLook =
  | { appearance: "field" }
  | {
      appearance: "setup";
      renderTrigger: (text: {
        name: string;
        effort: string | null;
        speed: string | null;
      }) => ReactNode;
    };

type ModelPickerProps = ModelPickerLook & {
  currentModel: string | null;
  currentEffort: string | null;
  efforts: ReadonlyArray<string>;
  speeds?: ReadonlyArray<ServiceTier>;
  currentSpeed?: ElevatedServiceTier | null;
  groups: ReadonlyArray<ModelProvider>;
  disabled: boolean;
  side: ModelPickerPropsSide;
  label?: string;
  portalContainer?: HTMLElement | null;
  onSelectModel: (model: string) => void;
  onSelectEffort: (effort: string | null) => void;
  onSelectSpeed?: (tier: ElevatedServiceTier | null) => void;
};

type ModelPickerPropsSide = "bottom";
