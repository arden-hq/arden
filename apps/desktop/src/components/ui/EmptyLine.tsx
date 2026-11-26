import type { ReactNode } from "react";
import clsx from "clsx";
import { emptyLineClass } from "@/components/ui/emptyLineClass";

export function EmptyLine({
  children,
  action,
  centered = false,
  className
}: {
  readonly children: ReactNode;
  readonly action?: ReactNode;
  readonly centered?: boolean;
  readonly className?: string;
}): React.JSX.Element {
  if (action === undefined)
    return <p className={clsx(emptyLineClass(centered), className)}>{children}</p>;
  return (
    <div className={clsx(emptyLineClass(centered), className)}>
      <span>{children}</span>
      {action}
    </div>
  );
}
