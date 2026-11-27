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
      className={clsx(
        "inline-grid flex-none place-items-center size-[var(--mark-size)] [&>.dot-loader]:m-[calc((var(--mark-size)-var(--space-5))/2)]",
        className
      )}
      style={withCssVars({ "--mark-size": `${size}px` })}
    >
      <DotLoader variant={motion} chroma="none" size={ICON.XL} />
    </span>
  );
}
