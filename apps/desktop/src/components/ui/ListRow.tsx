import "@/components/layout/row-list.css";
import {
  createElement,
  type ElementType,
  type HTMLAttributes,
  type ReactNode,
  type Ref
} from "react";
import clsx from "clsx";
import { Line } from "@/components/layout/Line";
import { Collapse } from "@/components/ui/Collapse";
import { EndSlot } from "@/components/ui/EndSlot";
import { endMarks, type LineEnd } from "@/components/ui/lineEnd";
import { RowShortcut, type ShortcutKeys } from "@/components/ui/Kbd";
import { Tooltip } from "@/components/ui/Tooltip";
import { useTruncatedWithin } from "@/hooks/useTruncated";
import { pressableRow } from "@/lib/dom/rowButton";
import { withCssVars } from "@/lib/dom/cssVars";
import { LIST_ROW_PROPS_SIZING, type ListRowPropsSizing } from "@/components/ui/ListRowValues";

type DataAttributes = { readonly [name: `data-${string}`]: string | undefined };

export const LIST_ROW = "list-row";

export const ROW_LIST = "row-list";
export const CONTENT_LINE = "content-line";
export const ROW_LIST_HAIRLINES = "row-list row-list--hairlines";
export const ROW_REACH = "row-reach";
const ROW_HANG = "row-hang";
export const LIST_ROWS_CAP = 5;

const has = (node: ReactNode): boolean =>
  node !== undefined && node !== null && node !== false && node !== "";

type RowElement = "button" | "a";
const ROW_ELEMENT: { readonly [Name in RowElement]: Name } = { button: "button", a: "a" };

const LIST_ROW_DENSITY = { compact: "compact", regular: "regular", tall: "tall" } as const;
type ListRowDensity = (typeof LIST_ROW_DENSITY)[keyof typeof LIST_ROW_DENSITY];

export type RowBinding = HTMLAttributes<HTMLElement> & { ref?: Ref<HTMLElement> | undefined };

const LIST_ROW_LOOK = { palette: "command-palette__row" } as const;
type ListRowLook = keyof typeof LIST_ROW_LOOK;

export type ListRowProps = Omit<HTMLAttributes<HTMLElement>, "children"> &
  DataAttributes & {
    ref?: Ref<HTMLElement> | undefined;
    as?: ElementType;
    bind?: RowBinding | undefined;
    look?: ListRowLook | undefined;
    density?: ListRowDensity;
    sizing?: ListRowPropsSizing | undefined;
    lead?: ReactNode;
    before?: readonly ReactNode[];
    label?: ReactNode;
    tooltip?: ReactNode;
    wrap?: boolean | undefined;
    tag?: ReactNode;
    detail?: ReactNode;
    cell?: ReactNode;
    meta?: ReactNode;
    shortcut?: ShortcutKeys | undefined;
    selected?: boolean | undefined;
    highlighted?: boolean | undefined;
    tone?: "danger" | undefined;
    quiet?: boolean | undefined;
    interactive?: boolean | undefined;
    pressable?: boolean | undefined;
    disabled?: boolean | undefined;
    href?: string | undefined;
    type?: "button" | "submit" | undefined;
    target?: string | undefined;
    rel?: string | undefined;
    children?: ReactNode;
    reveal?: boolean | undefined;
    panel?: ReactNode;
    open?: boolean | undefined;
    lazy?: boolean | undefined;
    end?: LineEnd | undefined;
    hang?: boolean | undefined;
  };

export function ListRow({
  as = "div",
  density = "regular",
  sizing = "fill",
  lead,
  before,
  label,
  tooltip,
  tag,
  detail,
  cell,
  meta,
  shortcut,
  selected,
  wrap,
  highlighted,
  tone,
  quiet,
  interactive,
  pressable = false,
  onKeyDown,
  reveal,
  disabled,
  type,
  panel,
  open = false,
  lazy,
  end,
  hang = false,
  className,
  onClick,
  bind,
  look,
  children,
  ...rest
}: ListRowProps): React.JSX.Element {
  const [titleRef, titleWhole] = useTruncatedWithin<HTMLSpanElement>(label);
  const [detailRef, detailWhole] = useTruncatedWithin<HTMLSpanElement>(detail);
  const whole = titleWhole ?? detailWhole;
  const hint =
    whole && tooltip ? (
      <>
        {whole}
        <br />
        {tooltip}
      </>
    ) : (
      (whole ?? tooltip)
    );
  const acts =
    as === ROW_ELEMENT.button ||
    as === ROW_ELEMENT.a ||
    onClick !== undefined ||
    interactive === true;
  const beside = end?.place !== undefined;
  const inRow = beside ? undefined : end;
  const own = {
    ...(as === ROW_ELEMENT.button ? { type: type ?? "button", disabled } : {}),
    ...(as !== ROW_ELEMENT.button && disabled ? { "aria-disabled": true } : {}),
    onClick,
    ...(pressable ? pressableRow(onKeyDown) : { onKeyDown }),
    "data-reveal-scope": reveal && !has(panel) && !beside ? "" : undefined,
    "data-wrap": wrap || undefined,
    "data-density": density === LIST_ROW_DENSITY.regular ? undefined : density,
    "data-sizing": sizing === LIST_ROW_PROPS_SIZING.content ? sizing : undefined,
    "data-selected": selected ? "true" : undefined,
    "data-highlighted": highlighted ? "" : undefined,
    "data-tone": tone,
    "data-quiet": quiet ? "" : undefined,
    "data-interactive": acts && as !== ROW_ELEMENT.button && as !== ROW_ELEMENT.a ? "" : undefined,
    ...endMarks(inRow)
  };
  const rowEl = createElement(
    as,
    {
      ...bind,
      ...rest,
      ...Object.fromEntries(Object.entries(own).filter(([, value]) => value !== undefined)),
      className: clsx(LIST_ROW, hang && !beside && ROW_HANG, look && LIST_ROW_LOOK[look], className)
    },
    has(lead) && <span className="list-row__lead">{lead}</span>,
    before?.map((node, index) => (
      <span
        key={index}
        className="list-row__before"
        style={withCssVars({
          gridColumn: `before-${index}`,
          "--row-before-narrow-display": `var(--row-list-before-${index}-narrow-display)`
        })}
      >
        {node}
      </span>
    )),
    children ??
      (has(label) || has(detail) ? (
        <span className="list-row__body">
          {has(tag) ? (
            <span className="list-row__line">
              <span ref={titleRef} className="list-row__title">
                {label}
              </span>
              {tag}
            </span>
          ) : (
            has(label) && (
              <span ref={titleRef} className="list-row__title">
                {label}
              </span>
            )
          )}
          {has(detail) && (
            <span ref={detailRef} className="list-row__detail">
              {detail}
            </span>
          )}
        </span>
      ) : null),
    has(cell) && <span className="list-row__cell">{cell}</span>,
    has(meta) && <span className="list-row__meta">{meta}</span>,
    shortcut !== undefined && <RowShortcut keys={shortcut} />,
    inRow !== undefined && <EndSlot end={inRow} part="list-row" />
  );
  const row = (
    <Tooltip label={hint} disabled={!has(hint)}>
      {rowEl}
    </Tooltip>
  );
  const line =
    beside && end !== undefined ? (
      <Line
        part="list-row-line"
        skin={hang ? ROW_HANG : undefined}
        end={end}
        data={{ "data-reveal-scope": reveal && !has(panel) ? "" : undefined }}
      >
        {row}
      </Line>
    ) : (
      row
    );
  if (!has(panel)) return line;
  return (
    <div className="list-row-group" data-reveal-scope="">
      {line}
      <Collapse open={open} mode="height" lazy={lazy} className="list-row-collapse">
        <div className="list-row__panel" inert={!open}>
          {panel}
        </div>
      </Collapse>
    </div>
  );
}
