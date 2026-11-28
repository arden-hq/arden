import type { ReactNode } from "react";

export function EndedSlider({
  ends,
  children
}: {
  ends: readonly [string, string];
  children: ReactNode;
}): React.JSX.Element {
  return (
    <div className="[--bar-width:100%]">
      {children}
      <span className="flex justify-between text-metadata text-muted">
        <span>{ends[0]}</span>
        <span>{ends[1]}</span>
      </span>
    </div>
  );
}
