import type { ReactNode } from "react";
import "./ended-slider.css";

export function EndedSlider({
  ends,
  children
}: {
  ends: readonly [string, string];
  children: ReactNode;
}): React.JSX.Element {
  return (
    <div className="ended-slider">
      {children}
      <span className="ended-slider__ends">
        <span>{ends[0]}</span>
        <span>{ends[1]}</span>
      </span>
    </div>
  );
}
