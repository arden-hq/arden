import { useRef, type ComponentPropsWithRef } from "react";
import { useElementBinding } from "@/lib/react/observeLayout";
import { useMergedRef } from "@/hooks/useMergedRef";
import { SCROLL_FADE, watchFade } from "@/components/ui/scrollFade";

export function EdgeScroll({
  children,
  className,
  ref,
  horizontal = false,
  protect,
  style,
  ...props
}: ComponentPropsWithRef<"div"> & {
  horizontal?: boolean;
  protect?: () => HTMLElement | undefined;
}): React.JSX.Element {
  const scroller = useRef<HTMLDivElement | null>(null);
  const attach = useMergedRef(scroller, ref);
  useElementBinding(
    scroller,
    () => (scroller.current ? watchFade(scroller.current, { x: horizontal, protect }) : undefined),
    [horizontal, protect],
    { beforePaint: true }
  );
  return (
    <div
      ref={attach}
      className={className ? `${SCROLL_FADE} ${className}` : SCROLL_FADE}
      style={horizontal ? { ...style, overflowX: "auto" } : style}
      {...props}
    >
      {children}
    </div>
  );
}
