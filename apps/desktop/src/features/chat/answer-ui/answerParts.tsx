import { Fragment, use, useState, type ReactNode } from "react";
import { formatFigure, type Format, type IconName, type PartProps } from "@arden-hq/answer-ui";
import Airplane01Icon from "@hugeicons/core-free-icons/Airplane01Icon";
import Calendar03Icon from "@hugeicons/core-free-icons/Calendar03Icon";
import Car01Icon from "@hugeicons/core-free-icons/Car01Icon";
import Clock01Icon from "@hugeicons/core-free-icons/Clock01Icon";
import Coins01Icon from "@hugeicons/core-free-icons/Coins01Icon";
import CreditCardIcon from "@hugeicons/core-free-icons/CreditCardIcon";
import FileValidationIcon from "@hugeicons/core-free-icons/FileValidationIcon";
import Hotel01Icon from "@hugeicons/core-free-icons/Hotel01Icon";
import Location01Icon from "@hugeicons/core-free-icons/Location01Icon";
import Restaurant01Icon from "@hugeicons/core-free-icons/Restaurant01Icon";
import ShieldUserIcon from "@hugeicons/core-free-icons/ShieldUserIcon";
import StarIcon from "@hugeicons/core-free-icons/StarIcon";
import Sun03Icon from "@hugeicons/core-free-icons/Sun03Icon";
import Train01Icon from "@hugeicons/core-free-icons/Train01Icon";
import Wallet01Icon from "@hugeicons/core-free-icons/Wallet01Icon";
import {
  useIsQueryLoading,
  useIsStreaming,
  useStateField,
  type ComponentRenderProps,
  type ComponentRenderer
} from "@openuidev/react-lang";
import { putInComposer } from "@/actions/composer";
import { RemoteImage, RemoteImageCard } from "@/components/domain/RemoteImage";
import {
  remoteImageHost,
  useWaitingRemoteImages,
  type RemoteImageSource
} from "@/components/domain/remoteImages";
import { Icon } from "@/components/icons";
import { Card, Stack } from "@/components/layout/Layout";
import { RowList, type RowListColumn } from "@/components/layout/RowList";
import { Text } from "@/components/layout/Text";
import { stackAttributes } from "@/components/layout/stackAttributes";
import { Badge } from "@/components/ui/Badge";
import { BareButton, Button } from "@/components/ui/Button";
import { ChoiceCard, ChoiceCardGroup } from "@/components/ui/ChoiceCard";
import { ImageGroup } from "@/components/ui/ImageGroup";
import { ListRow } from "@/components/ui/ListRow";
import { Skeleton } from "@/components/ui/Skeleton";
import { Slider } from "@/components/ui/Slider";
import { SwitchControl } from "@/components/ui/SwitchControl";
import { createTabs } from "@/components/ui/Tabs";
import { useImageGroupMember } from "@/components/ui/imageGroupMember";
import type { SliderUnit } from "@/components/ui/sliderGeometry";
import { InlineRows, InlineRowsPlaceholder } from "@/features/chat/components/InlineRows";
import { useCopy } from "@/hooks/useCopy";
import { parseInlineRows } from "@/lib/navigation/appDestination";
import { ICON } from "@/lib/theme/icons";
import { asNumber, buttonMessage, elementKeys, useControlsOff } from "./answerRuntime";
import { AnswerBlockHostContext } from "./blockHost";

const ICONS = {
  money: Coins01Icon,
  train: Train01Icon,
  weather: Sun03Icon,
  car: Car01Icon,
  wallet: Wallet01Icon,
  place: Location01Icon,
  calendar: Calendar03Icon,
  food: Restaurant01Icon,
  hotel: Hotel01Icon,
  shield: ShieldUserIcon,
  clock: Clock01Icon,
  flight: Airplane01Icon,
  card: CreditCardIcon,
  star: StarIcon,
  document: FileValidationIcon
} satisfies Record<IconName, unknown>;

const CONTROL_PARTS: ReadonlySet<string> = new Set(["Segmented", "Slider", "Switch", "Stepper"]);

export function Figure({ value, format }: { value: unknown; format: Format }): ReactNode {
  const streaming = useIsStreaming();
  const loading = useIsQueryLoading();
  if (format !== "text" && loading) return <>—</>;
  if (format === "text" || !Number.isFinite(asNumber(value))) return <>{String(value ?? "")}</>;
  if (streaming) return <>—</>;
  return <span className="tabular-nums">{formatFigure(value, format)}</span>;
}

export function Glyph({ name }: { name: IconName | undefined }): ReactNode {
  return name === undefined ? null : <Icon icon={ICONS[name]} size={ICON.MD} />;
}

function BlockStack({
  direction = "column",
  gap = "l",
  panel = false,
  nodes,
  renderNode
}: {
  readonly direction?: "column" | "row" | undefined;
  readonly gap?: "s" | "m" | "l" | undefined;
  readonly panel?: boolean;
  readonly nodes: readonly unknown[];
  readonly renderNode: ComponentRenderProps["renderNode"];
}) {
  const layout = stackAttributes({
    row: direction === "row",
    gap: ({ s: "sm", m: "md", l: "lg" } as const)[gap]
  });
  const keys = elementKeys(nodes);
  const groups: { readonly key: string; readonly controls: boolean; readonly nodes: unknown[] }[] =
    [];
  nodes.forEach((node, index) => {
    const key = keys[index] ?? `#${index}`;
    const controls =
      typeof node === "object" &&
      node !== null &&
      "typeName" in node &&
      typeof node.typeName === "string" &&
      CONTROL_PARTS.has(node.typeName);
    const last = groups.at(-1);
    if (controls && last?.controls === true) last.nodes.push(node);
    else groups.push({ key, controls, nodes: [node] });
  });
  return (
    <div
      {...layout}
      className={`au-stack ${layout.className}`}
      data-answer-panel={panel || undefined}
    >
      {groups.map((group) =>
        group.controls ? (
          <div
            key={group.key}
            className={`surface-panel px-[var(--au-inset)] py-[var(--au-inset-block)] flex gap-2 ${
              direction === "row"
                ? "flex-auto basis-full flex-row flex-wrap items-center gap-x-4 [&>*]:flex-auto [&>*]:basis-56"
                : "flex-col"
            }`}
            data-surface-level="2"
            data-row={direction === "row" || undefined}
          >
            {renderNode(group.nodes)}
          </div>
        ) : (
          <Fragment key={group.key}>{renderNode(group.nodes[0])}</Fragment>
        )
      )}
    </div>
  );
}

function Choice({
  name,
  value,
  render
}: {
  name: string;
  value: unknown;
  render: (current: string, pick: (v: string) => void, off: boolean) => ReactNode;
}) {
  const field = useStateField(name, value);
  const off = useControlsOff();
  return <>{render(String(field.value ?? ""), (v) => field.setValue(v), off)}</>;
}

const { Tabs: SegmentedTabs, Tab: SegmentedTab } = createTabs<string>();
const { Tabs: UnderTabs, Tab: UnderTab } = createTabs<string>();

const AU_FIELD =
  "grid items-center gap-3 min-h-[var(--control-size-md)] [&>[role=tablist]]:justify-self-start";
const AU_FIELD_LABELED = `${AU_FIELD} grid-cols-[var(--au-field-label-track)_minmax(0,1fr)]`;
const AU_FIELD_LABEL = "[font:var(--type-label)] text-ink-soft";
const AU_STEPPER_BTN =
  "appearance-none border-0 w-[var(--control-size-sm)] h-[calc(var(--control-size-sm)-var(--space-1))] rounded-control bg-[light-dark(var(--panel),var(--control-bg))] shadow-[var(--control-shadow)] text-ink [font:var(--type-label)] text-lede cursor-default transition-[transform,opacity] duration-[var(--motion-snap)] ease-[var(--smooth-out)] active:scale-[var(--press-scale)] disabled:cursor-default";

export const StackPart: ComponentRenderer<PartProps<"Stack">> = ({ props, renderNode }) => (
  <BlockStack
    direction={props.direction}
    gap={props.gap}
    nodes={props.children}
    renderNode={renderNode}
  />
);

export const ChildPart: ComponentRenderer<unknown> = () => null;

export const SegmentedPart: ComponentRenderer<PartProps<"Segmented">> = ({ props }) => {
  const field = useStateField(props.name, props.value);
  const off = useControlsOff();
  const items = props.options.map((o) => o.props);
  return (
    <div className={props.label ? AU_FIELD_LABELED : `${AU_FIELD} grid-cols-[minmax(0,1fr)]`}>
      {props.label ? <span className={AU_FIELD_LABEL}>{props.label}</span> : null}
      <SegmentedTabs
        value={String(field.value ?? items[0]?.value ?? "")}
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

export const SliderPart: ComponentRenderer<PartProps<"Slider">> = ({ props }) => {
  const field = useStateField(props.label, props.value);
  const off = useControlsOff();
  const value = asNumber(field.value ?? props.min);
  const unit: SliderUnit = !props.unit
    ? "count"
    : (NAMED_UNIT.get(props.unit) ?? { spelled: props.unit });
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
          unit={unit}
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

function useImageGate(addresses: readonly (string | undefined)[]) {
  const images = addresses.flatMap((src): RemoteImageSource[] => {
    const host = src === undefined ? undefined : remoteImageHost(src);
    return host === undefined || src === undefined ? [] : [{ src, host }];
  });
  const waiting = useWaitingRemoteImages(images);
  const streaming = useIsStreaming();
  return {
    card: waiting.length === 0 ? null : <RemoteImageCard images={waiting} trustable={!streaming} />,
    allWaiting: waiting.length > 0 && waiting.length === images.length,
    shows: (src: string | undefined) =>
      src !== undefined &&
      images.some((image) => image.src === src) &&
      !waiting.some((image) => image.src === src)
  };
}

export const VisualCardsPart: ComponentRenderer<PartProps<"VisualCards">> = ({ props }) => {
  const cards = props.cards.map((c) => c.props);
  const gate = useImageGate(cards.map((c) => c.image));
  return (
    <div className="flex flex-col gap-2 [&>.remote-image]:min-h-0">
      {gate.card}
      <Choice
        name={props.name}
        value={props.value}
        render={(current, pick, off) => (
          <ChoiceCardGroup presentation="visual" label={props.name}>
            {cards.map((c) => (
              <ChoiceCard
                key={c.value}
                presentation="visual"
                checked={current === c.value}
                disabled={off}
                title={c.title}
                detail={c.body}
                badge={c.tag ? <Badge icon={<Glyph name={c.icon} />}>{c.tag}</Badge> : null}
                onClick={() => pick(c.value)}
                media={
                  gate.shows(c.image) ? (
                    <img src={c.image} alt="" referrerPolicy="no-referrer" decoding="async" />
                  ) : null
                }
              />
            ))}
          </ChoiceCardGroup>
        )}
      />
    </div>
  );
};

export const OptionCardsPart: ComponentRenderer<PartProps<"OptionCards">> = ({ props }) => (
  <Choice
    name={props.name}
    value={props.value}
    render={(current, pick, off) => (
      <ChoiceCardGroup presentation="option" label={props.name}>
        {props.options
          .map((o) => o.props)
          .map((c) => (
            <ChoiceCard
              key={c.value}
              presentation="option"
              checked={current === c.value}
              disabled={off}
              title={c.title}
              detail={c.body}
              icon={<Glyph name={c.icon} />}
              badge={c.tag ? <Badge>{c.tag}</Badge> : null}
              onClick={() => pick(c.value)}
            />
          ))}
      </ChoiceCardGroup>
    )}
  />
);

export const TabsPart: ComponentRenderer<PartProps<"Tabs">> = ({ props, renderNode }) => {
  const items = props.items.map((t) => t.props);
  return (
    <Choice
      name={props.name}
      value={props.value}
      render={(current, pick, off) => {
        const shown = items.find((t) => t.value === current) ?? items[0];
        return (
          <div className="flex flex-col items-start gap-3 [&>[data-answer-panel]]:self-stretch">
            <UnderTabs
              value={shown?.value ?? ""}
              onChange={(next) => {
                if (!off) pick(next);
              }}
              label={props.name}
              variant="pill"
            >
              {items.map((t) => (
                <UnderTab key={t.value} value={t.value} disabled={off}>
                  {t.label}
                </UnderTab>
              ))}
            </UnderTabs>
            <BlockStack panel nodes={shown?.children ?? []} renderNode={renderNode} />
          </div>
        );
      }}
    />
  );
};

function GalleryPhoto({
  src,
  caption
}: {
  readonly src: string;
  readonly caption?: string | undefined;
}) {
  const { ref, open } = useImageGroupMember({ src, alt: caption || "Photo" });
  return (
    <BareButton
      ref={ref}
      className="group relative appearance-none border-0 my-0 cursor-zoom-in overflow-hidden rounded-panel bg-[var(--au-slot)] shadow-[var(--shadow-2)]"
      data-reveal-scope
      onClick={open}
      aria-label={caption ? `Enlarge ${caption}` : "Enlarge photo"}
    >
      <img
        src={src}
        alt={caption ?? ""}
        referrerPolicy="no-referrer"
        decoding="async"
        className="block size-full max-w-none rounded-none shadow-none object-cover transition-transform duration-[var(--motion-slow)] ease-[var(--smooth-out)] group-hover:scale-[1.03]"
      />
      {caption ? (
        <span
          className="absolute left-2 bottom-2 max-w-[calc(100%-var(--space-4))] flex"
          data-reveal
        >
          <Badge onMedia truncate>
            {caption}
          </Badge>
        </span>
      ) : null}
    </BareButton>
  );
}

export const GalleryPart: ComponentRenderer<PartProps<"Gallery">> = ({ props }) => {
  const photos = props.photos.map((p) => p.props);
  const gate = useImageGate(photos.map((p) => p.src));
  let cols = "grid-cols-[2fr_1fr_1fr]";
  if (photos.length === 1) cols = "grid-cols-1";
  else if (photos.length === 2) cols = "grid-cols-2";
  return (
    <ImageGroup>
      <div className="flex flex-col gap-2 [&>.remote-image]:min-h-0">
        {gate.allWaiting ? null : gate.card}
        <div
          className={`relative grid ${cols} auto-rows-[calc(var(--space-4)*12)] gap-2 [&>.remote-image]:absolute [&>.remote-image]:inset-0 [&>.remote-image]:min-h-0`}
          data-count={photos.length}
        >
          {photos.map((p, i) =>
            gate.shows(p.src) ? (
              <GalleryPhoto key={p.src + i} src={p.src} caption={p.caption} />
            ) : (
              <div
                key={p.src + i}
                className="relative overflow-hidden rounded-panel bg-[var(--au-slot)] cursor-default"
                data-waiting=""
              />
            )
          )}
          {gate.allWaiting ? gate.card : null}
        </div>
      </div>
    </ImageGroup>
  );
};

export const CopyPart: ComponentRenderer<PartProps<"Copy">> = ({ props }) => {
  const [copied, copy] = useCopy();
  const streaming = useIsStreaming();
  return (
    <div className="flex">
      <Button variant="secondary" disabled={streaming} onClick={() => void copy(props.text)}>
        <span className="au-copy" key={copied ? "y" : "n"}>
          {copied ? "Copied" : props.label}
        </span>
      </Button>
    </div>
  );
};

export const ButtonPart: ComponentRenderer<PartProps<"Button">> = ({ props }) => {
  const host = use(AnswerBlockHostContext);
  const off = useControlsOff();
  const message = buttonMessage(props.label, props.action);
  return (
    <div className="flex">
      <Button
        variant={props.variant ?? "secondary"}
        disabled={off || props.disabled === true || host === null || message === undefined}
        onClick={() => {
          if (host !== null && message !== undefined)
            putInComposer(host.sessionId, message, { answer: true });
        }}
      >
        {props.label}
      </Button>
    </div>
  );
};

export const RowsPart: ComponentRenderer<PartProps<"Rows">> = ({ props }) => {
  const streaming = useIsStreaming();
  const body = props.refs.join("\n");
  if (streaming) return <InlineRowsPlaceholder body={body} />;
  return parseInlineRows(body) === null ? null : <InlineRows body={body} />;
};

export const ImagePart: ComponentRenderer<PartProps<"Image">> = ({ props }) => {
  const streaming = useIsStreaming();
  const host = remoteImageHost(props.src);
  const [failed, setFailed] = useState<string | undefined>(undefined);
  if (host === undefined) return null;
  if (failed === props.src) {
    return (
      <figure className="flex flex-col gap-1.5">
        <div className="grid place-items-center min-h-24 px-[var(--au-inset)] py-[var(--au-inset-block)] rounded-panel bg-[var(--au-slot)] [font:var(--type-meta)] text-muted text-center">
          {props.caption || "The image did not load"}
        </div>
      </figure>
    );
  }
  return (
    <figure
      className="flex flex-col gap-1.5 [&>button]:block [&>button]:w-full [&_img]:block [&_img]:w-full [&_img]:max-h-112 [&_img]:object-contain [&_img]:bg-sunken [&_img]:rounded-panel [&_img]:shadow-[var(--shadow-2)]"
      onErrorCapture={() => setFailed(props.src)}
    >
      <RemoteImage src={props.src} alt={props.caption ?? ""} trustable={!streaming} />
      {props.caption ? (
        <figcaption className="[font:var(--type-meta)] text-muted">{props.caption}</figcaption>
      ) : null}
    </figure>
  );
};

export function BlockHeader({
  title,
  subtitle
}: {
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
}): React.JSX.Element {
  return (
    <Stack gap="hair">
      <div className="text-lg font-semibold [line-height:var(--leading-title)] [letter-spacing:var(--tracking-title)] text-ink">
        {title}
      </div>
      {subtitle ? <div className="[font:var(--type-meta)] text-muted">{subtitle}</div> : null}
    </Stack>
  );
}

export function AnswerBlockPending(): React.JSX.Element {
  return (
    <BlockHeader
      title={<Skeleton width="40%" height="1lh" />}
      subtitle={<Skeleton width="60%" height="1lh" />}
    />
  );
}
