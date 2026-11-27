import { ChartLayout } from "./chartPrimitives";
import { ChartKey } from "@/components/ui/charts/ChartSwatch";

export interface ChartLegendEntry {
  key: string;
  label: string;
  color: string;
  value?: string;
  share?: string;
}

export function ChartLegend({
  entries,
  shape,
  steady = false
}: {
  entries: readonly ChartLegendEntry[];
  shape?: "square" | "line";
  steady?: boolean;
}): React.JSX.Element {
  return (
    <ChartLayout part="legend" steady={steady}>
      {entries.map((entry) => (
        <ChartLayout part="series" key={entry.key}>
          <ChartKey color={entry.color} {...(shape === undefined ? {} : { shape })}>
            {entry.label}
          </ChartKey>
          {entry.value !== undefined && <b>{entry.value}</b>}
          {entry.share !== undefined && <span className="chart-legend__share">{entry.share}</span>}
        </ChartLayout>
      ))}
    </ChartLayout>
  );
}
