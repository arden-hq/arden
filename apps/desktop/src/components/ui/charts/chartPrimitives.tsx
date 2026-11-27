import "@/components/layout/chart-layout.css";
import "@/components/ui/charts/charts.css";
import type { ReactNode } from "react";
import clsx from "clsx";
import { ROW_LIST_HAIRLINES } from "@/components/ui/ListRow";
import { stackAttributes } from "@/components/layout/stackAttributes";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { ChartKey } from "@/components/ui/charts/ChartSwatch";
import { withCssVars } from "@/lib/dom/cssVars";
import {
  chartPartAttributes,
  chartTipShellAttributes,
  type ChartHover,
  type ChartPart
} from "./chartLayoutRecipe";

export function ChartLayout({
  part,
  steady,
  children
}: {
  part: ChartPart;
  steady?: boolean;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <div
      {...chartPartAttributes({ part, stack: stackAttributes, hairlines: ROW_LIST_HAIRLINES })}
      data-steady={steady || undefined}
    >
      {children}
    </div>
  );
}

export function ChartHit({
  as: Tag,
  hover,
  hitKey,
  label,
  onPress,
  pressed,
  className,
  style,
  children
}: {
  as: "g" | "div";
  hover: ChartHover;
  hitKey: string;
  label: string;
  onPress?: () => void;
  pressed?: boolean;
  className?: string;
  style?: Record<`--${string}`, string>;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <Tag
      className={clsx(
        "cursor-default focus-visible:outline-none data-[as=div]:focus-visible:shadow-[var(--focus-ring)]",
        className
      )}
      data-as={Tag}
      data-hot={hover.active?.key === hitKey || undefined}
      data-pressed={pressed || undefined}
      tabIndex={onPress === undefined ? undefined : 0}
      role={onPress === undefined ? "img" : "button"}
      aria-label={label}
      aria-pressed={onPress === undefined ? undefined : (pressed ?? false)}
      style={style === undefined ? undefined : withCssVars(style)}
      onKeyDown={
        onPress === undefined
          ? undefined
          : (event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              onPress();
            }
      }
      onClick={onPress}
      {...hover.bind(hitKey)}
    >
      {children}
    </Tag>
  );
}

export interface ChartTipRow {
  key: string;
  label: string;
  value: string;
  amount: number;
  color?: string;
}

const defaultTotal = (amount: number): string => String(Number(amount.toFixed(2)));
const EMPTY_RECT = new DOMRect();

export function ChartTip({
  hover,
  title,
  rows,
  formatTotal = defaultTotal
}: {
  hover: ChartHover;
  title?: ReactNode;
  rows: readonly ChartTipRow[];
  formatTotal?: (amount: number) => string;
}): React.JSX.Element {
  return (
    <AnchoredPopover
      open={hover.active !== null}
      onClose={hover.clear}
      anchor={hover.active?.rect ?? EMPTY_RECT}
      side="inline"
      size="content"
      gap={6}
      passive
      instant
      leaveInstantly
      closeOnScroll
      className={chartTipShellAttributes().className}
    >
      <ChartLayout part="tip">
        {title !== undefined && <div className="chart-tip__title">{title}</div>}
        <ChartLayout part="tip-rows">
          <ChartLayout part="tip-lines">
            {rows.map((row) => (
              <ChartLayout part="tip-row" key={row.key}>
                {row.color === undefined ? (
                  row.label
                ) : (
                  <ChartKey color={row.color}>{row.label}</ChartKey>
                )}
                <b>{row.value}</b>
              </ChartLayout>
            ))}
          </ChartLayout>
          {rows.length > 1 && (
            <ChartLayout part="tip-total">
              Total
              <b>{formatTotal(rows.reduce((sum, row) => sum + row.amount, 0))}</b>
            </ChartLayout>
          )}
        </ChartLayout>
      </ChartLayout>
    </AnchoredPopover>
  );
}
