import type { ComponentProps } from "react";
import clsx from "clsx";

type ElementName = "button" | "div";

export type MarkerVariant = "default" | "separator" | "time";

export function Marker({
  variant = "default",
  as = "div",
  className,
  ...props
}: Omit<ComponentProps<"button">, "ref"> & {
  variant?: MarkerVariant;
  as?: ElementName;
}): React.JSX.Element {
  const Tag = as as "button";
  return (
    <Tag
      data-variant={variant}
      className={clsx(
        "group/marker flex min-h-4 w-full items-center gap-2 text-fixed-metadata leading-[calc(1/0.75)] text-muted",
        variant === "time" ? "justify-center text-center tabular-nums select-none" : "text-left",
        variant === "separator" &&
          "before:mr-1 before:h-px before:min-w-0 before:flex-1 before:bg-line after:ml-1 after:h-px after:min-w-0 after:flex-1 after:bg-line",
        Tag === "button" && "select-none",
        className
      )}
      {...props}
    />
  );
}

export function MarkerIcon({ className, ...props }: ComponentProps<"span">): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      className={clsx("grid size-3.5 shrink-0 place-items-center [&_svg]:size-3.5", className)}
      {...props}
    />
  );
}

export function MarkerContent({ className, ...props }: ComponentProps<"span">): React.JSX.Element {
  return (
    <span
      className={clsx(
        "min-w-0 break-words group-data-[variant=separator]/marker:flex-none group-data-[variant=separator]/marker:text-center group-data-[variant=time]/marker:flex-none group-data-[variant=time]/marker:text-center",
        className
      )}
      {...props}
    />
  );
}
