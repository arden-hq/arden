import clsx from "clsx";
import type { ReactNode } from "react";

export function Caption({
  children,
  tone = "faint",
  as: Tag = "h3",
  className
}: {
  children: ReactNode;
  tone?: "faint" | "muted";
  as?: "h3" | "div";
  className?: string;
}): React.JSX.Element {
  return (
    <Tag
      className={clsx(
        "m-0 text-xs font-medium",
        tone === "muted" ? "text-muted" : "text-muted",
        className
      )}
    >
      {children}
    </Tag>
  );
}
