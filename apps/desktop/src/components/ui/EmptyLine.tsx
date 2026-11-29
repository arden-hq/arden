import type { ReactNode } from "react";
import clsx from "clsx";
import { emptyLineClass } from "@/components/ui/emptyLineClass";

const FILL_CLASS = "chat-terminal__placeholder";

export function EmptyLine({
  children,
  action,
  centered = false,
  fill = false,
  className
}: {
  readonly children: ReactNode;
  readonly action?: ReactNode;
  readonly centered?: boolean;
  readonly fill?: boolean;
  readonly className?: string;
}): React.JSX.Element {
  if (action === undefined)
    return (
      <p className={clsx(emptyLineClass(centered), fill && FILL_CLASS, className)}>{children}</p>
    );
  return (
    <div className={clsx(emptyLineClass(centered), fill && FILL_CLASS, className)}>
      <span>{children}</span>
      {action}
    </div>
  );
}
