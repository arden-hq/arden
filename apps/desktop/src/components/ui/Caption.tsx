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
        "text-xs font-medium",
        tone === CAPTION_TONE.muted ? "text-muted" : "text-muted",
        className
      )}
    >
      {children}
    </Tag>
  );
}

const CAPTION_TONE = { faint: "faint", muted: "muted" } as const;
type CaptionTone = (typeof CAPTION_TONE)[keyof typeof CAPTION_TONE];
