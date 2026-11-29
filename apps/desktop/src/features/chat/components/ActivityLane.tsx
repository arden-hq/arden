import type { ComponentPropsWithRef, ReactNode } from "react";

export function ActivityLane({
  children,
  activity,
  line,
  className,
  ...props
}: ComponentPropsWithRef<"div"> & { activity: ReactNode; line?: "surface" }): React.JSX.Element {
  return (
    <div {...props} className={`activity-lane ${className ?? ""}`} data-surface-line={line}>
      <div className="activity-lane__content">{children}</div>
      <div className="board-trace activity-lane__slot">{activity}</div>
    </div>
  );
}
