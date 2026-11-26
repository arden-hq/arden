import { ICON } from "@/lib/theme/icons";
import clsx from "clsx";
import { DotLoader, type DotLoaderVariant } from "@/components/ui/DotLoader";
import { withCssVars } from "@/lib/dom/cssVars";

export function MotionMark({
  motion,
  size,
  className
}: {
  readonly motion: DotLoaderVariant;
  readonly size: number;
  readonly className?: string | undefined;
}): React.JSX.Element {
  return (
    <span
      aria-hidden
      className={clsx("motion-mark", className)}
      style={withCssVars({ "--motion-mark-size": `${size}px` })}
    >
      <DotLoader variant={motion} chroma="none" size={ICON.XL} />
    </span>
  );
}
