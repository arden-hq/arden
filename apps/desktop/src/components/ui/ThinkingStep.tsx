import clsx from "clsx";
import type { CSSProperties, ReactNode } from "react";

export function ThinkingStep({
  node,
  last = false,
  className,
  style,
  children
}: {
  node: ReactNode;
  last?: boolean | undefined;
  className?: string | undefined;
  style?: CSSProperties | undefined;
  children: ReactNode;
}) {
  return (
    <span className={clsx("dp-thread-step flex w-full items-start", className)} style={style}>
      <span className="dp-thread-node flex flex-col items-center shrink-0 self-stretch">
        <span className="dp-thread-glyph grid place-items-center">{node}</span>
        {!last && <span aria-hidden className="dp-thread-rail" />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">{children}</span>
    </span>
  );
}
