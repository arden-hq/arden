import type { ReactNode } from "react";
import "./name-plate.css";

export function NamePlate({
  lead,
  children
}: {
  lead: ReactNode;
  children: string;
}): React.JSX.Element {
  return (
    <div className="name-plate">
      {lead}
      <span className="name-plate__name">{children}</span>
    </div>
  );
}
