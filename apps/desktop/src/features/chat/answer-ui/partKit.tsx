import { stackAttributes } from "@/components/layout/stackAttributes";
import { ICON } from "@/lib/theme/icons";
import { Fragment, type ReactNode } from "react";
import {
  useIsQueryLoading,
  useIsStreaming,
  useStateField,
  type ComponentRenderProps
} from "@openuidev/react-lang";
import { elementKeys } from "@/features/chat/answer-ui/elementKeys";
import { formatFigure, type Format, type IconName } from "@arden-hq/answer-ui";
import { Icon } from "@/components/icons";
import { asNumber } from "@/features/chat/answer-ui/rows";
import { useControlsOff } from "@/features/chat/answer-ui/blockHost";
import Coins01Icon from "@hugeicons/core-free-icons/Coins01Icon";
import Train01Icon from "@hugeicons/core-free-icons/Train01Icon";
import Sun03Icon from "@hugeicons/core-free-icons/Sun03Icon";
import Car01Icon from "@hugeicons/core-free-icons/Car01Icon";
import Wallet01Icon from "@hugeicons/core-free-icons/Wallet01Icon";
import Location01Icon from "@hugeicons/core-free-icons/Location01Icon";
import Calendar03Icon from "@hugeicons/core-free-icons/Calendar03Icon";
import Restaurant01Icon from "@hugeicons/core-free-icons/Restaurant01Icon";
import Hotel01Icon from "@hugeicons/core-free-icons/Hotel01Icon";
import ShieldUserIcon from "@hugeicons/core-free-icons/ShieldUserIcon";
import Clock01Icon from "@hugeicons/core-free-icons/Clock01Icon";
import Airplane01Icon from "@hugeicons/core-free-icons/Airplane01Icon";
import CreditCardIcon from "@hugeicons/core-free-icons/CreditCardIcon";
import StarIcon from "@hugeicons/core-free-icons/StarIcon";
import FileValidationIcon from "@hugeicons/core-free-icons/FileValidationIcon";
import { FORMAT } from "@/lib/protocolValues/answer-ui-format";

export function Figure({ value, format }: { value: unknown; format: Format }): ReactNode {
  const streaming = useIsStreaming();
  const loading = useIsQueryLoading();
  if (format !== FORMAT.text && loading) return <>—</>;
  if (format === FORMAT.text || !Number.isFinite(asNumber(value)))
    return <>{String(value ?? "")}</>;
  if (streaming) return <>—</>;
  return <span className="tabular-nums">{formatFigure(value, format)}</span>;
}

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

export function Glyph({ name }: { name: IconName | undefined }): React.JSX.Element | null {
  return name === undefined ? null : <Icon icon={ICONS[name]} size={ICON.MD} />;
}

const CONTROL_PARTS: ReadonlySet<string> = new Set(["Segmented", "Slider", "Switch", "Stepper"]);

const isControl = (node: unknown): boolean =>
  typeof node === "object" &&
  node !== null &&
  "typeName" in node &&
  typeof node.typeName === "string" &&
  CONTROL_PARTS.has(node.typeName);

export function BlockStack({
  direction = "column",
  gap = "l",
  panel = false,
  nodes,
  renderNode
}: {
  readonly direction?: BlockStackDirection | undefined;
  readonly gap?: "s" | "m" | "l" | undefined;
  readonly panel?: boolean;
  readonly nodes: readonly unknown[];
  readonly renderNode: ComponentRenderProps["renderNode"];
}): React.JSX.Element {
  const layout = stackAttributes({
    row: direction === BLOCK_STACK_DIRECTION.row,
    gap: ({ s: "sm", m: "md", l: "lg" } as const)[gap]
  });
  const keys = elementKeys(nodes);
  const groups: { readonly key: string; readonly controls: boolean; readonly nodes: unknown[] }[] =
    [];
  nodes.forEach((node, index) => {
    const key = keys[index] ?? `#${index}`;
    const controls = isControl(node);
    const last = groups.at(-1);
    if (controls && last?.controls === true) last.nodes.push(node);
    else groups.push({ key, controls, nodes: [node] });
  });
  const children = groups.map((group) =>
    group.controls ? (
      <div
        key={group.key}
        className="au-controls surface-panel"
        data-surface-level="2"
        data-row={direction === BLOCK_STACK_DIRECTION.row || undefined}
      >
        {renderNode(group.nodes)}
      </div>
    ) : (
      <Fragment key={group.key}>{renderNode(group.nodes[0])}</Fragment>
    )
  );
  return (
    <div
      {...layout}
      className={`au-stack ${layout.className}`}
      data-answer-panel={panel || undefined}
    >
      {children}
    </div>
  );
}

const BLOCK_STACK_DIRECTION = { column: "column", row: "row" } as const;
type BlockStackDirection = (typeof BLOCK_STACK_DIRECTION)[keyof typeof BLOCK_STACK_DIRECTION];

export function Choice({
  name,
  value,
  render
}: {
  name: string;
  value: unknown;
  render: (current: string, pick: (v: string) => void, off: boolean) => ReactNode;
}): React.JSX.Element {
  const field = useStateField(name, value);
  const off = useControlsOff();
  return <>{render(String(field.value ?? ""), (v) => field.setValue(v), off)}</>;
}
