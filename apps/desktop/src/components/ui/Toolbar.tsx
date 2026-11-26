import type { HTMLAttributes, KeyboardEvent, Ref } from "react";
import clsx from "clsx";
import "@/components/ui/toolbar.css";
import "@/components/layout/navigation.css";
import { TOOLBAR_CHROME, type ToolbarChrome } from "@/components/ui/ToolbarValues";
import { KEY } from "@/lib/dom/keys";

type ToolbarGap = "xs" | "sm" | "md" | "lg";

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
    if (key !== KEY.arrowLeft && key !== KEY.arrowRight && key !== KEY.home && key !== KEY.end)
      return;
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
        "toolbar",
        chrome === TOOLBAR_CHROME.browser && "browser-pane__chrome",
        className
      )}
      onKeyDown={move}
    />
  );
}

function nextIndex(key: string, at: number, count: number): number {
  if (key === KEY.home) return 0;
  if (key === KEY.end) return count - 1;
  return (at + (key === KEY.arrowRight ? 1 : -1) + count) % count;
}
