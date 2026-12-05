import type { ContextMenuPosition } from "@/components/ui/ContextMenu";
import { rowMenuTriggers } from "@/components/ui/rowMenu";
import { createContext, use, useRef, type ReactNode, type Ref, type RefObject } from "react";
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { useReducedMotionConfig } from "motion/react";
import clsx from "clsx";
import { Tooltip } from "@/components/ui/Tooltip";
import { useTruncated } from "@/hooks/useTruncated";
import { useSelectionIndicator } from "@/components/ui/useSelectionIndicator";
import { TabIndicator } from "@/components/ui/TabIndicator";
import { CORNER } from "@/components/layout/corners";

type Variant = "plain" | "segmented" | "pill" | "sidebar";
type Orientation = "horizontal" | "vertical";

export const PILL_TABS_CLASS =
  "arden-pill-tabs [--pill-tab-pad:var(--tab-word-inset,calc(var(--text-inset)-var(--row-inset)))] flex min-w-0 items-center gap-1";

const LIST_CLASS: Record<Variant, string> = {
  plain: "flex",
  sidebar: "flex",
  segmented:
    "arden-segmented [--surface-radius:var(--r-control)] justify-self-start self-start inline-flex items-center rounded-[var(--surface-radius)] bg-[var(--segmented-track)] shadow-[var(--segmented-track-shadow)] data-[fill=true]:flex data-[fill=true]:w-full",
  pill: PILL_TABS_CLASS
};
type Size = "sm" | "md" | "lg";

interface TabsContextValue<T extends string> {
  value: T;
  variant: Variant;
}

export interface TabsProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  variant?: Variant;
  orientation?: Orientation;
  size?: Size;
  fill?: boolean;
  label?: string;
  overflow?: "scroll-capped";
  listRef?: RefObject<HTMLDivElement | null>;
  options?: readonly TabOption<T>[];
  children?: ReactNode;
}

interface TabOption<T extends string> {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
  tooltip?: string;
  shortcut?: string;
  disabled?: boolean | undefined;
}

type TabBase<T extends string> = {
  value: T;
  id?: string;
  "aria-label"?: string;
  controls?: string;
  disabled?: boolean | undefined;
  title?: string | undefined;
  shortcut?: string | undefined;
  onMenu?: ((at: ContextMenuPosition) => void) | undefined;
};

export type TabProps<T extends string> = TabBase<T> &
  (
    | {
        label: string;
        count?: number;
        lead?: ReactNode;
        children?: never;
      }
    | { label?: never; count?: never; lead?: never; children?: ReactNode }
  );

function tabLabel(children: ReactNode, labelRef?: Ref<HTMLSpanElement>): ReactNode {
  return (
    <span ref={labelRef} className="min-w-0 truncate">
      {children}
    </span>
  );
}

export function createTabs<T extends string>(): {
  Tabs: (props: TabsProps<T>) => ReactNode;
  Tab: (props: TabProps<T>) => ReactNode;
} {
  const TabsContext = createContext<TabsContextValue<T> | null>(null);

  function useTabsContext(): TabsContextValue<T> {
    const ctx = use(TabsContext);
    if (!ctx) throw new Error("<Tab> must be used inside <Tabs>");
    return ctx;
  }

  function Tabs({
    value,
    onChange,
    variant = "pill",
    orientation = "horizontal",
    size = "md",
    fill,
    label,
    overflow,
    listRef: externalListRef,
    options,
    children
  }: TabsProps<T>) {
    const internalListRef = useRef<HTMLDivElement>(null);
    const listRef = externalListRef ?? internalListRef;
    const reducedMotion = useReducedMotionConfig() ?? false;
    const { geometry, ready } = useSelectionIndicator({
      containerRef: listRef,
      value: variant === "plain" || variant === "pill" ? undefined : value,
      kind: variant === "sidebar" ? "sidebar" : "segmented"
    });

    return (
      <TabsContext.Provider value={{ value, variant }}>
        <BaseTabs.Root
          value={value}
          orientation={orientation}
          className="contents"
          onValueChange={(next: T) => {
            if (next !== value) onChange(next);
          }}
        >
          <BaseTabs.List
            ref={listRef}
            activateOnFocus
            aria-label={label}
            data-tabs-variant={variant}
            data-size={size}
            data-fill={fill ? "true" : undefined}
            data-tabs-overflow={overflow}
            data-selection-track={variant === "segmented" ? "segmented" : undefined}
            {...(variant === "segmented" ? CORNER.control : {})}
            className={clsx(
              "arden-tabs relative",
              LIST_CLASS[variant],
              orientation === "vertical" && "flex-col",
              overflow === "scroll-capped" &&
                "shrink-0 [&_[role=tab]]:flex-none [&_[role=tab]]:max-w-40"
            )}
          >
            {variant !== "plain" && variant !== "pill" && (
              <TabIndicator
                variant={variant}
                geometry={geometry}
                ready={ready}
                reducedMotion={reducedMotion}
              />
            )}
            {options?.map((option) =>
              typeof option.label === "string" ? (
                <Tab
                  key={option.value}
                  value={option.value}
                  label={option.label}
                  lead={option.icon}
                  title={option.tooltip}
                  shortcut={option.shortcut}
                  disabled={option.disabled}
                />
              ) : (
                <Tab
                  key={option.value}
                  value={option.value}
                  title={option.tooltip}
                  shortcut={option.shortcut}
                  disabled={option.disabled}
                >
                  {option.icon}
                  {tabLabel(option.label)}
                </Tab>
              )
            )}
            {children}
          </BaseTabs.List>
        </BaseTabs.Root>
      </TabsContext.Provider>
    );
  }

  function Tab({
    value,
    label,
    count,
    lead,
    id,
    "aria-label": ariaLabel,
    controls,
    disabled,
    title,
    shortcut,
    onMenu,
    children
  }: TabProps<T>) {
    const ctx = useTabsContext();
    const active = ctx.value === value;
    const labelText = label ?? (typeof children === "string" ? children : undefined);
    const fullLabel = tabName(labelText, count);
    const [labelRef, labelCut] = useTruncated<HTMLSpanElement>(labelText ?? "");
    const menu = onMenu ? rowMenuTriggers(onMenu) : undefined;

    function tabButtonClass(variant: typeof ctx.variant): string {
      if (variant === "sidebar") {
        return "arden-tab group relative z-[var(--z-raised)] block w-full h-[var(--control-size-md)] px-3 text-muted type-rail-item text-left transition-[color,transform] duration-fast ease-out hover:text-ink data-[active=true]:text-ink data-[active=true]:bg-transparent data-[active=true]:shadow-none focus-visible:shadow-[var(--focus-ring)] motion-reduce:transition-none";
      }
      if (variant === "pill") {
        return "arden-pill-tab group relative z-[var(--z-raised)] inline-flex min-w-0 shrink-[1000000] aria-selected:shrink aria-selected:max-w-full items-center min-h-[var(--control-size-sm)] px-[var(--pill-tab-pad)] rounded-control text-muted type-body whitespace-nowrap transition-[color,background] duration-[var(--motion-snap)] ease-[var(--smooth-out)] hover:text-ink aria-selected:text-ink aria-selected:bg-[var(--state-selected-bg)]";
      }
      if (variant === "plain") {
        return "arden-tab relative z-[var(--z-raised)]";
      }
      return "group relative z-[var(--z-raised)] inline-flex items-center justify-center flex-1 min-h-[calc(var(--control-size-sm)-var(--selection-track-padding)*2)] [[data-size=md]_&]:min-h-[calc(var(--control-size-md)-var(--selection-track-padding)*2)] [[data-size=lg]_&]:min-h-[calc(var(--control-size-lg)-var(--selection-track-padding)*2)] px-[var(--tab-inline-padding)] text-muted text-[length:var(--text-label)] font-medium whitespace-nowrap [transition:color_var(--tabs-dur)_var(--smooth-out),transform_var(--motion-snap)_var(--smooth-out)] hover:text-ink-soft aria-selected:text-ink [[data-size=lg]_&]:px-3.5 [[data-size=lg]_&]:text-[length:var(--text-body)]";
    }

    function tabContentClass(variant: typeof ctx.variant): string {
      if (variant === "sidebar") {
        return "arden-tab-content relative z-[var(--z-control-content)] grid w-full h-[var(--control-size-md)] grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-2";
      }
      if (variant === "pill") {
        return "relative z-[var(--z-control-content)] inline-flex min-w-0 overflow-hidden items-center gap-[var(--tab-content-gap)] [&>svg]:flex-none";
      }
      return "relative z-[var(--z-control-content)] inline-flex items-center gap-[var(--tab-content-gap)] [&>svg]:flex-none";
    }

    const button = (
      <BaseTabs.Tab
        value={value}
        id={id}
        aria-label={ariaLabel ?? fullLabel}
        aria-controls={controls}
        data-active={active ? "true" : undefined}
        data-tab-value={value}
        data-selection-value={value}
        {...(ctx.variant === "sidebar" ? CORNER.row : {})}
        disabled={disabled}
        onKeyDown={menu?.onKeyDown}
        onContextMenu={menu?.onContextMenu}
        {...(ctx.variant === "segmented" ? CORNER.fill : {})}
        className={tabButtonClass(ctx.variant)}
      >
        <span className={tabContentClass(ctx.variant)}>
          {label !== undefined && (
            <>
              {lead}
              {tabLabel(label, labelRef)}
              {count !== undefined && (
                <span className="arden-tab-count flex-none ms-[calc(var(--tab-count-gap)-var(--tab-content-gap))] text-muted type-meta-strong tabular-nums">
                  {count}
                </span>
              )}
            </>
          )}
          {label === undefined && typeof children === "string" && tabLabel(children, labelRef)}
          {label === undefined && typeof children !== "string" && children}
        </span>
      </BaseTabs.Tab>
    );

    const hint = title ?? (labelCut ? fullLabel : undefined);
    return labelText !== undefined || title || shortcut ? (
      <Tooltip
        label={hint}
        shortcut={shortcut}
        disabled={hint === undefined && shortcut === undefined}
      >
        {button}
      </Tooltip>
    ) : (
      button
    );
  }

  return { Tabs, Tab };
}

function tabName(label: string | undefined, count: number | undefined): string | undefined {
  if (label === undefined) return undefined;
  return count === undefined ? label : `${label}, ${count}`;
}
