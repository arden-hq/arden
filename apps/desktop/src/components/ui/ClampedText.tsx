import type { ReactNode } from "react";
import { useClampedText, type HeldOpen } from "@/components/ui/useClampedText";
import clsx from "clsx";

export function ClampedText({
  lines,
  held,
  className,
  children
}: {
  lines: number;
  held?: HeldOpen;
  className?: string;
  children: ReactNode;
}): React.JSX.Element {
  const { clip, over, open, toggle } = useClampedText(lines, held);
  return (
    <>
      <div
        {...clip}
        className={clsx("clamped-text", className)}
        data-clamp-lines={lines}
        data-clamp-open={open ? "true" : "false"}
      >
        {children}
      </div>
      {over && (
        <button type="button" className="clamped-text__more" aria-expanded={open} onClick={toggle}>
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </>
  );
}
