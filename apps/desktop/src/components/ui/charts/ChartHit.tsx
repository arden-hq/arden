import type { ReactNode } from "react";
import clsx from "clsx";
import type { ChartHover } from "@/components/ui/charts/useChartHover";
import { withCssVars } from "@/lib/dom/cssVars";

interface ChartHitProps {
  as: "g" | "div";
  hover: ChartHover;
  hitKey: string;
  label: string;
  onPress?: () => void;
  pressed?: boolean;
  className?: string;
  style?: Record<`--${string}`, string>;
  children: ReactNode;
}

export function ChartHit({
  as,
  hover,
  hitKey,
  label,
  onPress,
  pressed,
  className,
  style,
  children
}: ChartHitProps): React.JSX.Element {
  const Tag = as;
  const hot = hover.active?.key === hitKey;
  return (
    <Tag
      className={clsx(
        "cursor-default focus-visible:outline-none data-[as=div]:focus-visible:shadow-[var(--focus-ring)]",
        className
      )}
      data-as={as}
      data-hot={hot || undefined}
      data-pressed={pressed || undefined}
      tabIndex={onPress === undefined ? undefined : 0}
      role={onPress === undefined ? "img" : "button"}
      aria-label={label}
      aria-pressed={onPress === undefined ? undefined : (pressed ?? false)}
      style={style === undefined ? undefined : withCssVars(style)}
      onKeyDown={
        onPress === undefined
          ? undefined
          : (event) => {
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              onPress();
            }
      }
      onClick={onPress}
      {...hover.bind(hitKey)}
    >
      {children}
    </Tag>
  );
}
