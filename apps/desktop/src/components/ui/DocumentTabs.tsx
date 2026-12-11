import { useAfterFrames, useOncePerFrame } from "@/lib/react/useFrames";
import { isMenuKey, menuAtPointer, menuAtRow } from "@/components/ui/rowMenu";
import { useRef, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref } from "react";
import { useReducedMotionConfig } from "motion/react";
import { X } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import type { ContextMenuPosition } from "@/components/ui/ContextMenu";
import { documentTabShells, selectedDocumentTabShell } from "@/components/ui/documentTabGeometry";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { stackAttributes } from "@/components/layout/stackAttributes";
import { Line } from "@/components/layout/Line";
import { PILL_TABS_CLASS } from "@/components/ui/Tabs";
import { Tooltip } from "@/components/ui/Tooltip";
import { useTruncated } from "@/hooks/useTruncated";
import { useMergedRef } from "@/hooks/useMergedRef";
import { rovingIndex } from "@/lib/dom/keyboard";
import { ICON } from "@/lib/theme/icons";
import { useEventListener } from "@/lib/react/useEventListener";
import { useAfterLayout, useResizeObserver } from "@/lib/react/observeLayout";

export interface DocumentTab {
  id: string;
  label: string;
  title?: string;
  lead?: ReactNode;
  trail?: ReactNode;
  closeLabel?: string;
  panelId?: string;
  domId?: string;
  field?: ReactNode;
}

export function DocumentTabs({
  tabs,
  selectedId,
  onSelect,
  onClose,
  onMenu,
  label,
  after,
  disabled = false,
  listRef
}: {
  tabs: readonly DocumentTab[];
  selectedId: string | undefined;
  onSelect: (id: string) => void;
  onClose?: (id: string) => void;
  onMenu?: (id: string, at: ContextMenuPosition) => void;
  label: string;
  after?: ReactNode;
  disabled?: boolean;
  listRef?: Ref<HTMLDivElement>;
}): React.JSX.Element {
  const scroller = useRef<HTMLDivElement | null>(null);
  const restoreFocus = useRef(false);
  const reducedMotion = useReducedMotionConfig() ?? false;
  const attach = useMergedRef(scroller, listRef);

  const tabButtons = () =>
    Array.from(scroller.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []);

  const keepSelectedVisible = (smooth: boolean) => {
    const list = scroller.current;
    const selected = list ? selectedDocumentTabShell({ list }) : undefined;
    if (!list || typeof selected?.scrollIntoView !== "function") return;
    const style = getComputedStyle(list);
    const paddedWidth =
      list.clientWidth - parseFloat(style.scrollPaddingLeft) - parseFloat(style.scrollPaddingRight);
    selected.scrollIntoView({
      inline: selected.getBoundingClientRect().width > paddedWidth ? "center" : "nearest",
      block: "nearest",
      behavior: smooth && !reducedMotion ? "smooth" : "auto"
    });
  };
  const focusFrame = useOncePerFrame(() => keepSelectedVisible(false));
  const visibleDeps = [selectedId, tabs.length, reducedMotion];
  useAfterLayout(() => {
    keepSelectedVisible(true);
    return focusFrame.cancel;
  }, visibleDeps);
  useEventListener(
    scroller,
    "focusin",
    () => {
      focusFrame.request();
    },
    { beforePaint: true }
  );
  useEventListener(
    scroller,
    "wheel",
    (event) => {
      const list = scroller.current;
      if (!list || event.ctrlKey) return;
      if (list.scrollWidth <= list.clientWidth + 1) return;
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || event.deltaY === 0) return;
      const before = list.scrollLeft;
      list.scrollLeft += event.deltaY;
      if (list.scrollLeft !== before) event.preventDefault();
    },
    { passive: false }
  );
  useResizeObserver(
    () => {
      const list = scroller.current;
      return list ? [list, ...documentTabShells({ list })] : [];
    },
    () => focusFrame.request(),
    visibleDeps,
    { beforePaint: true }
  );

  useAfterFrames(
    () => {
      if (!restoreFocus.current) return;
      restoreFocus.current = false;
      scroller.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    },
    1,
    { restartOn: [selectedId, tabs.length] }
  );

  const close = (id: string, fromKeyboard: boolean) => {
    if (disabled) return;
    restoreFocus.current = fromKeyboard;
    onClose?.(id);
  };

  const raiseMenu = (id: string, at: ContextMenuPosition) => onMenu?.(id, at);

  const onTabKeyDown = (event: KeyboardEvent<HTMLElement>, tab: DocumentTab, index: number) => {
    if (event.target !== event.currentTarget.querySelector('[role="tab"]')) return;
    if (isMenuKey(event)) {
      if (!onMenu) return;
      event.preventDefault();
      event.stopPropagation();
      raiseMenu(tab.id, menuAtRow(event.target as HTMLElement));
      return;
    }
    if (event.key === "Delete" && tab.closeLabel !== undefined) {
      event.preventDefault();
      close(tab.id, true);
      return;
    }
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const next =
      tabs[
        rovingIndex({ key: event.key, current: index, count: tabs.length, forward: "ArrowRight" })
      ];
    if (!next) return;
    event.preventDefault();
    onSelect(next.id);
    tabButtons()[tabs.indexOf(next)]?.focus();
  };

  const onTabContextMenu = (event: MouseEvent<HTMLElement>, tab: DocumentTab) => {
    if (!onMenu) return;
    event.preventDefault();
    const trigger = event.currentTarget.querySelector<HTMLElement>('[role="tab"]');
    if (!trigger) return;
    raiseMenu(tab.id, menuAtPointer(event, trigger));
  };

  const closeButton = (tab: DocumentTab, closeLabel: string, selected: boolean) => (
    <Button
      iconOnly
      size="2xs"
      iconFootprint="inline"
      data-reveal={selected ? undefined : true}
      title={closeLabel}
      aria-label={closeLabel}
      tabIndex={selected ? 0 : -1}
      disabled={disabled}
      onClick={() => close(tab.id, false)}
    >
      <X aria-hidden size={ICON.XS} />
    </Button>
  );

  const layout = stackAttributes({ row: true, nowrap: true, gap: "xs" });
  return (
    <div {...layout} className={`${layout.className} min-w-0 flex-[0_1_auto]`}>
      <EdgeScroll
        ref={attach}
        horizontal
        protect={() => {
          const list = scroller.current;
          return list ? selectedDocumentTabShell({ list }) : undefined;
        }}
        className={`${PILL_TABS_CLASS} flex-[0_1_auto] overflow-x-auto overflow-y-hidden [overscroll-behavior-x:contain] [scrollbar-width:none] scroll-px-4`}
        role="tablist"
        aria-label={label}
      >
        {tabs.map((tab, index) => {
          const selected = tab.id === selectedId;
          const closable = tab.closeLabel !== undefined;
          const field = selected ? tab.field : undefined;
          return (
            <Line
              key={tab.id}
              part="doc-tab"
              skin="[--line-gap:var(--space-1)] [--line-pad-start:var(--pill-tab-pad)] [--line-inset-end:var(--pill-tab-pad)] [--end-control:var(--control-lane-inline-width)] [--end-host-radius:var(--r-control)] [--line-end-min:calc((var(--control-size-sm)-var(--end-control))/2)] flex-none min-h-[var(--control-size-sm)] rounded-control text-muted type-body whitespace-nowrap transition-[color,background] duration-fast ease-out hover:text-ink data-[selected=true]:text-ink data-[selected=true]:bg-fill-selected data-[field=true]:w-[clamp(8rem,40cqi,22rem)] data-[field=true]:max-w-full data-[field=true]:focus-within:shadow-[var(--focus-ring-inset)]"
              data={{
                "data-reveal-scope": "",
                "data-selected": selected ? "true" : undefined,
                "data-closable": closable ? "true" : undefined,
                "data-field": field === undefined ? undefined : "true"
              }}
              on={{
                onKeyDown: (event) => onTabKeyDown(event, tab, index),
                onContextMenu: (event) => onTabContextMenu(event, tab)
              }}
              end={
                tab.closeLabel === undefined
                  ? undefined
                  : {
                      kind: "icon",
                      node: closeButton(tab, tab.closeLabel, selected)
                    }
              }
            >
              <TabButton
                tab={tab}
                selected={selected}
                disabled={disabled}
                showLabel={field === undefined}
                onSelect={onSelect}
              />
              {field !== undefined && (
                <div className="flex min-w-0 h-full flex-1 items-center type-control [&>*]:flex [&>*]:min-w-0 [&>*]:flex-1 [&_input]:w-full [&_input]:min-w-0 [&_input]:text-ink [&_input]:bg-transparent [&_input]:type-[inherit] [&_input]:outline-none">
                  {field}
                </div>
              )}
            </Line>
          );
        })}
      </EdgeScroll>
      {after}
    </div>
  );
}

function TabButton({
  tab,
  selected,
  disabled,
  showLabel,
  onSelect
}: {
  tab: DocumentTab;
  selected: boolean;
  disabled: boolean | undefined;
  showLabel: boolean;
  onSelect: (id: string) => void;
}) {
  const [labelRef, cut] = useTruncated<HTMLSpanElement>(tab.label);
  return (
    <Tooltip label={tab.title ?? tab.label} disabled={tab.title === undefined && !cut}>
      <button
        type="button"
        role="tab"
        id={tab.domId}
        className="relative z-[var(--z-raised)] inline-flex items-center min-w-0 max-w-47.5 min-h-0 rounded-control text-inherit bg-transparent type-body whitespace-nowrap text-start transition-[color,background] duration-fast ease-out focus-visible:outline-none focus-visible:shadow-[var(--focus-ring-inset)] [[data-field=true]_&]:flex-none [&>.arden-tab-content]:inline-flex [&>.arden-tab-content]:min-w-0 [&>.arden-tab-content]:overflow-hidden [&>.arden-tab-content]:items-center [&>.arden-tab-content]:gap-[var(--tab-content-gap)] [&>.arden-tab-content>svg]:flex-none"
        aria-selected={selected}
        aria-controls={tab.panelId}
        tabIndex={selected ? 0 : -1}
        disabled={disabled}
        onClick={() => onSelect(tab.id)}
      >
        <span className="arden-tab-content">
          {tab.lead}
          {showLabel && (
            <span
              ref={labelRef}
              className="arden-tab-label min-w-0 overflow-hidden text-ellipsis whitespace-nowrap"
            >
              {tab.label}
            </span>
          )}
          {tab.trail}
        </span>
      </button>
    </Tooltip>
  );
}
