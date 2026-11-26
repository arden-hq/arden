import "@/components/layout/content-layout.css";
import clsx from "clsx";
import { useRef, type ComponentPropsWithoutRef } from "react";
import { useScrollFade } from "@/components/ui/scrollFade";

export interface CodeWellProps extends ComponentPropsWithoutRef<"pre"> {
  padded?: boolean;
  presentation?: "well" | "reading";
  size?: "compact";
}

export function CodeWell({
  padded = true,
  presentation = "well",
  size,
  className,
  ...props
}: CodeWellProps): React.JSX.Element {
  const body = useRef<HTMLPreElement>(null);
  useScrollFade(body, true);
  return (
    <div
      data-code-presentation={presentation}
      data-code-size={size}
      className={clsx(
        "arden-code-well scroll-frame",
        padded && "arden-code-well--padded",
        className
      )}
    >
      <pre {...props} ref={body} className="arden-code-well__body scroll-frame__body" />
    </div>
  );
}
