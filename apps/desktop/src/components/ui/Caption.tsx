import clsx from "clsx";
import type { ReactNode } from "react";

export function Caption({
  children,
  tone = "faint",
  as: Tag = "h3",
  className
}: {
  children: ReactNode;
  tone?: CaptionTone;
  as?: "h3" | "div";
  className?: string;
}): React.JSX.Element {
  return (
    <Tag
      className={clsx(
        "text-fixed-metadata leading-[calc(1/0.75)] font-medium",
        tone === "muted" ? "text-muted" : "text-muted",
        className
      )}
    >
      {children}
    </Tag>
  );
}

type CaptionTone = "faint" | "muted";
