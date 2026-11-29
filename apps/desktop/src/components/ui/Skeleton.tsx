import { createContext, use, type ReactNode } from "react";
import clsx from "clsx";

const InGroup = createContext(false);

export function SkeletonGroup({
  children,
  label = "Loading",
  className,
  inline = false
}: {
  readonly children: ReactNode;
  readonly label?: string;
  readonly className?: string;
  readonly inline?: boolean;
}): React.JSX.Element {
  return (
    <div role="status" className={className} data-inline={inline || undefined}>
      <span className="sr-only">{label}</span>
      <InGroup value>{children}</InGroup>
    </div>
  );
}

interface SkeletonProps {
  width?: number | string;
  height?: number | string;
  radius?: number;
  className?: string;
}

export function Skeleton({
  width = "100%",
  height = "1rem",
  radius,
  className
}: SkeletonProps): React.JSX.Element {
  const grouped = use(InGroup);
  const style = (w: number | string) => ({
    width: w,
    height,
    ...(radius != null ? { borderRadius: radius } : null)
  });
  if (grouped)
    return <div aria-hidden className={clsx("skeleton", className)} style={style(width)} />;
  return (
    <div role="status" className={clsx("skeleton", className)} style={style(width)}>
      <span className="sr-only">Loading</span>
    </div>
  );
}
