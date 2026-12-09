import "@/components/layout/row-list.css";
import {
  useRef,
  useState,
  type ElementType,
  type FocusEvent,
  type HTMLAttributes,
  type PointerEvent,
  type ReactNode,
  type Ref
} from "react";
import clsx from "clsx";
import { Line } from "@/components/layout/Line";
import { Collapse } from "@/components/ui/Collapse";
import { EndSlot } from "@/components/ui/EndSlot";
import { endMarks, type LineEnd } from "@/components/ui/lineEnd";
import { RowShortcut, type ShortcutKeys } from "@/components/ui/Kbd";
import { AnchoredTooltip, Tooltip } from "@/components/ui/Tooltip";
import { useMergedRef } from "@/hooks/useMergedRef";
import { truncatedTextWithin } from "@/hooks/useTruncated";
import { pressableRow } from "@/lib/dom/rowButton";
import { withCssVars } from "@/lib/dom/cssVars";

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

type ListRowDensity = "compact" | "regular" | "tall";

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
  ref,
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
  onPointerEnter,
  onPointerLeave,
  onPointerDown,
  onFocus,
  onBlur,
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
  const rowRef = useRef<HTMLElement>(null);
  const lineRef = useRef<HTMLSpanElement>(null);
  const titleRef = useRef<HTMLSpanElement>(null);
  const detailRef = useRef<HTMLSpanElement>(null);
  const pointerFocusRef = useRef(false);
  const [truncatedTip, setTruncatedTip] = useState<{ text: string; instant: boolean } | null>(null);
  const boundRef = useMergedRef(rowRef, bind?.ref);
  const attachRow = useMergedRef(boundRef, ref);

  const checkTruncated = (instant: boolean) => {
    let truncatedTag: string | null = null;
    if (lineRef.current !== null) {
      for (const child of lineRef.current.children) {
        if (child === titleRef.current || !(child instanceof HTMLElement)) continue;
        truncatedTag = truncatedTextWithin(child);
        if (truncatedTag !== null) break;
      }
    }
    const measured =
      truncatedTextWithin(titleRef.current) ??
      truncatedTag ??
      truncatedTextWithin(detailRef.current);
    setTruncatedTip((prev) => {
      if (measured === null) return prev === null ? prev : null;
      if (prev !== null && prev.text === measured && prev.instant === instant) return prev;
      return { text: measured, instant };
    });
  };
  const clearTruncated = () => {
    setTruncatedTip((prev) => (prev === null ? prev : null));
  };

  const handlePointerEnter = (event: PointerEvent<HTMLElement>) => {
    if (event.pointerType !== "touch") checkTruncated(false);
    (onPointerEnter ?? bind?.onPointerEnter)?.(event);
  };
  const handlePointerLeave = (event: PointerEvent<HTMLElement>) => {
    pointerFocusRef.current = false;
    clearTruncated();
    (onPointerLeave ?? bind?.onPointerLeave)?.(event);
  };
  const handlePointerDown = (event: PointerEvent<HTMLElement>) => {
    pointerFocusRef.current = true;
    clearTruncated();
    (onPointerDown ?? bind?.onPointerDown)?.(event);
  };
  const handleFocus = (event: FocusEvent<HTMLElement>) => {
    if (event.target === event.currentTarget) {
      if (pointerFocusRef.current) pointerFocusRef.current = false;
      else checkTruncated(true);
    }
    (onFocus ?? bind?.onFocus)?.(event);
  };
  const handleBlur = (event: FocusEvent<HTMLElement>) => {
    pointerFocusRef.current = false;
    clearTruncated();
    (onBlur ?? bind?.onBlur)?.(event);
  };

  const staticTooltip = has(tooltip);
  const whole = truncatedTip?.text ?? null;
  let hint: ReactNode = tooltip;
  if (whole !== null) {
    if (!staticTooltip) {
      hint = whole;
    } else if (typeof tooltip !== "string" || !tooltip.includes(whole)) {
      hint = (
        <>
          {whole}
          <br />
          {tooltip}
        </>
      );
    }
  }
  const acts = as === "button" || as === "a" || onClick !== undefined || interactive === true;
  const beside = end?.place !== undefined;
  const inRow = beside ? undefined : end;
  const own = {
    ...(as === "button" ? { type: type ?? "button", disabled } : {}),
    ...(as !== "button" && disabled ? { "aria-disabled": true } : {}),
    onClick,
    ...(pressable ? pressableRow(onKeyDown) : { onKeyDown }),
    "data-reveal-scope": reveal && !has(panel) && !beside ? "" : undefined,
    "data-wrap": wrap || undefined,
    "data-density": density === "regular" ? undefined : density,
    "data-sizing": sizing === "content" ? sizing : undefined,
    "data-selected": selected ? "true" : undefined,
    "data-highlighted": highlighted ? "" : undefined,
    "data-tone": tone,
    "data-quiet": quiet ? "" : undefined,
    "data-interactive": acts && as !== "button" && as !== "a" ? "" : undefined,
    ...endMarks(inRow)
  };
  const Tag = as;
  const rowEl = (
    <Tag
      {...bind}
      {...rest}
      {...Object.fromEntries(Object.entries(own).filter(([, value]) => value !== undefined))}
      ref={attachRow}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onPointerDown={handlePointerDown}
      onFocus={handleFocus}
      onBlur={handleBlur}
      className={clsx(
        LIST_ROW,
        hang && !beside && ROW_HANG,
        look && LIST_ROW_LOOK[look],
        className
      )}
    >
      {has(lead) && <span className="list-row__lead">{lead}</span>}
      {before?.map((node, index) => (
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
      ))}
      {children ??
        (has(label) || has(detail) ? (
          <span className="list-row__body">
            {has(tag) ? (
              <span ref={lineRef} className="list-row__line">
                <span ref={titleRef} className="list-row__title">
                  {label}
                </span>
                {typeof tag === "string" || typeof tag === "number" ? <span>{tag}</span> : tag}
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
        ) : null)}
      {has(cell) && <span className="list-row__cell">{cell}</span>}
      {has(meta) && <span className="list-row__meta">{meta}</span>}
      {shortcut !== undefined && <RowShortcut keys={shortcut} />}
      {inRow !== undefined && <EndSlot end={inRow} part="list-row" />}
    </Tag>
  );
  const row = staticTooltip ? (
    <Tooltip label={hint}>{rowEl}</Tooltip>
  ) : (
    <>
      {rowEl}
      {truncatedTip !== null && (
        <AnchoredTooltip
          anchor={rowRef}
          label={truncatedTip.text}
          delay={!truncatedTip.instant}
          onClose={clearTruncated}
        />
      )}
    </>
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

export type ListRowPropsSizing = "fill" | "content";
