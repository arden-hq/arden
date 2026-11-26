import type { ContextMenuPosition } from "@/components/ui/ContextMenu";
import { rowMenuTriggers } from "@/components/ui/rowMenu";
import {
  createContext,
  use,
  useCallback,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject
} from "react";
import { useReducedMotionConfig } from "motion/react";
import clsx from "clsx";
import { Tooltip } from "@/components/ui/Tooltip";
import { useTruncated } from "@/hooks/useTruncated";
import { rovingIndex } from "@/lib/dom/keyboard";
import { useSelectionIndicator } from "@/components/ui/useSelectionIndicator";
import { TabIndicator } from "@/components/ui/TabIndicator";
import "@/components/layout/navigation.css";
import "@/components/layout/rail-list.css";
import { CORNER } from "@/components/layout/corners";

const VARIANT = {
  plain: "plain",
  segmented: "segmented",
  pill: "pill",
  sidebar: "sidebar"
} as const;
type Variant = (typeof VARIANT)[keyof typeof VARIANT];
const ORIENTATION = { horizontal: "horizontal", vertical: "vertical" } as const;
type Orientation = (typeof ORIENTATION)[keyof typeof ORIENTATION];

const LIST_CLASS: Record<Variant, string> = {
  plain: "flex",
  sidebar: "flex",
  segmented: "arden-segmented",
  pill: "arden-pill-tabs"
};
type Size = "sm" | "md" | "lg";

interface TabsContextValue<T extends string> {
  value: T;
  select: (value: T) => void;
  tabValues: WeakMap<HTMLElement, T>;
  orientation: Orientation;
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
    <span ref={labelRef} className="arden-tab-label">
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
      value: variant === VARIANT.plain || variant === VARIANT.pill ? undefined : value,
      kind: variant === VARIANT.sidebar ? "sidebar" : "segmented"
    });
    const [tabValues] = useState(() => new WeakMap<HTMLElement, T>());
    const select = useCallback(
      (nextValue: T) => {
        if (nextValue === value) return;
        onChange(nextValue);
      },
      [onChange, value]
    );

    return (
      <TabsContext.Provider value={{ value, select, tabValues, orientation, variant }}>
        <div
          ref={listRef}
          role="tablist"
          aria-label={label}
          aria-orientation={orientation}
          data-tabs-variant={variant}
          data-size={size}
          data-fill={fill ? "true" : undefined}
          data-tabs-overflow={overflow}
          data-selection-track={variant === VARIANT.segmented ? "segmented" : undefined}
          {...(variant === VARIANT.segmented ? CORNER.control : {})}
          className={clsx(
            "arden-tabs",
            LIST_CLASS[variant],
            orientation === ORIENTATION.vertical && "flex-col"
          )}
        >
          {variant !== VARIANT.plain && variant !== VARIANT.pill && (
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
        </div>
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
    const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
      menu?.onKeyDown(event);
      const horizontal = ctx.orientation === ORIENTATION.horizontal;
      const nextKey = horizontal ? "ArrowRight" : "ArrowDown";
      const prevKey = horizontal ? "ArrowLeft" : "ArrowUp";
      if (![nextKey, prevKey, "Home", "End"].includes(event.key)) return;
      const tablist = event.currentTarget.closest('[role="tablist"]');
      if (!tablist) return;
      const tabs = Array.from(
        tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]:not([disabled])')
      );
      const index = tabs.indexOf(event.currentTarget);
      if (index === -1) return;
      event.preventDefault();
      const next = rovingIndex({
        key: event.key,
        current: index,
        count: tabs.length,
        forward: nextKey
      });
      const target = tabs[next];
      if (target === undefined) return;
      target.focus();
      const nextValue = ctx.tabValues.get(target);
      if (nextValue !== undefined) ctx.select(nextValue);
    };

    const button = (
      <button
        ref={(node) => {
          if (node) ctx.tabValues.set(node, value);
        }}
        type="button"
        role="tab"
        id={id}
        aria-label={ariaLabel ?? fullLabel}
        aria-controls={controls}
        aria-selected={active}
        tabIndex={active ? 0 : -1}
        data-active={active ? "true" : undefined}
        data-tab-value={value}
        data-selection-value={value}
        disabled={disabled}
        onClick={() => ctx.select(value)}
        onKeyDown={onKeyDown}
        onContextMenu={menu?.onContextMenu}
        {...(ctx.variant === VARIANT.segmented ? CORNER.fill : {})}
        className={clsx(
          "arden-tab group",
          ctx.variant === VARIANT.segmented && "arden-segmented-tab",
          ctx.variant === VARIANT.pill && "arden-pill-tab"
        )}
      >
        <span className="arden-tab-content relative z-[var(--z-control-content)]">
          {label !== undefined && (
            <>
              {lead}
              {tabLabel(label, labelRef)}
              {count !== undefined && <span className="arden-tab-count">{count}</span>}
            </>
          )}
          {label === undefined && typeof children === "string" && tabLabel(children, labelRef)}
          {label === undefined && typeof children !== "string" && children}
        </span>
      </button>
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
