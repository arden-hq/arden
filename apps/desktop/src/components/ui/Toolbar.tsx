import type { HTMLAttributes, KeyboardEvent, Ref } from "react";
import clsx from "clsx";

type ToolbarGap = "xs" | "sm" | "md" | "lg";

const GAP_VAR: Record<ToolbarGap, string> = {
  xs: "[--toolbar-gap:var(--space-1)]",
  sm: "[--toolbar-gap:var(--space-1-5)]",
  md: "[--toolbar-gap:var(--space-2)]",
  lg: "[--toolbar-gap:var(--space-3)]"
};

const CHROME_CLASS: Record<ToolbarChrome, string> = {
  browser: "browser-pane__chrome [--toolbar-gap:var(--space-1-5)] py-2 px-[var(--toolbar-gap)]",
  terminal:
    "[--toolbar-gap:var(--space-1)] h-[calc(var(--control-size-lg)+var(--space-2-5))] ps-4 pe-3 shrink-0 max-[600px]:px-2"
};

const FOCUSABLE =
  'button:not([disabled]), [href], [role="button"]:not([aria-disabled="true"]), [role="menuitem"]';

export function Toolbar({
  ref,
  label,
  align = "box",
  wrap = false,
  gap = "md",
  chrome,
  arrows = false,
  className,
  onKeyDown,
  ...rest
}: Omit<HTMLAttributes<HTMLDivElement>, "role" | "aria-label"> & {
  ref?: Ref<HTMLDivElement> | undefined;
  label: string;
  align?: "box" | "text";
  wrap?: boolean;
  gap?: ToolbarGap;
  chrome?: ToolbarChrome;
  arrows?: boolean;
}): React.JSX.Element {
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (!arrows || event.defaultPrevented) return;
    const key = event.key;
    if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || target.closest("input, textarea, select, [role=tab]"))
      return;
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const at = items.indexOf(target);
    if (at < 0) return;
    const next = nextIndex(key, at, items.length);
    event.preventDefault();
    items[next]?.focus();
  };
  return (
    <div
      {...rest}
      ref={ref}
      role="toolbar"
      aria-label={label}
      data-gap={gap}
      data-chrome={chrome}
      data-align={align}
      data-wrap={wrap || undefined}
      data-line=""
      className={clsx(
        "toolbar flex items-center gap-[var(--toolbar-gap,var(--space-2))]",
        chrome === undefined ? GAP_VAR[gap] : CHROME_CLASS[chrome],
        wrap && "flex-wrap",
        className
      )}
      onKeyDown={move}
    />
  );
}

function nextIndex(key: string, at: number, count: number): number {
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return (at + (key === "ArrowRight" ? 1 : -1) + count) % count;
}

export type ToolbarChrome = "browser" | "terminal";
