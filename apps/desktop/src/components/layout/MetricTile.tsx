import type { ReactElement, ReactNode } from "react";
import "./metric-tile.css";

export function MetricGrid({
  ruled = false,
  children
}: {
  ruled?: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="metric-grid" data-ruled={ruled || undefined}>
      {children}
    </div>
  );
}

export function MetricTile({
  label,
  value,
  detail,
  valueTitle
}: {
  label: ReactNode;
  value: ReactNode;
  detail?: ReactNode;
  valueTitle?: string | undefined;
}): ReactElement {
  return (
    <div className="metric-tile">
      <div className="metric-tile__label">{label}</div>
      <div className="metric-tile__value" title={valueTitle}>
        {value}
      </div>
      {detail ? <div className="metric-tile__detail">{detail}</div> : null}
    </div>
  );
}
