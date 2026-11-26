import type { ReactElement, ReactNode } from "react";
import "./id-line.css";

export function IdLine({
  label,
  id,
  action
}: {
  label: string;
  id: string;
  action: ReactNode;
}): ReactElement {
  return (
    <div className="id-line">
      <span>{label}</span>
      <code title={id}>{id}</code>
      {action}
    </div>
  );
}
