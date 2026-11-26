import type { ReactElement, ReactNode } from "react";
import "./outcome.css";

export function Outcome({
  icon,
  title,
  note
}: {
  icon: ReactNode;
  title: string;
  note: string;
}): ReactElement {
  return (
    <div className="outcome">
      <div className="outcome__title" role="status">
        {icon}
        {title}
      </div>
      <p className="outcome__note">{note}</p>
    </div>
  );
}
