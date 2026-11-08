import { isMenuKey, menuAtPointer, menuAtRow } from "@/components/ui/rowMenu";
import "@/components/ui/document-tabs.css";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref
} from "react";
import { useReducedMotionConfig } from "motion/react";
import { X } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import type { ContextMenuPosition } from "@/components/ui/ContextMenu";
import { documentTabShells, selectedDocumentTabShell } from "@/components/ui/documentTabGeometry";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { stackAttributes } from "@/components/layout/stackAttributes";
import { Line } from "@/components/layout/Line";
import { Tooltip } from "@/components/ui/Tooltip";
import { useTruncated } from "@/hooks/useTruncated";
import { useMergedRef } from "@/hooks/useMergedRef";
import { rovingIndex } from "@/lib/dom/keyboard";
import { ICON } from "@/lib/theme/icons";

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
}) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const restoreFocus = useRef(false);
  const reducedMotion = useReducedMotionConfig() ?? false;
  const attach = useMergedRef(scroller, listRef);

  const tabButtons = () =>
    Array.from(scroller.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []);

  useLayoutEffect(() => {
    const list = scroller.current;
    if (!list) return;
    const keepSelectedVisible = (smooth: boolean) => {
      const selected = selectedDocumentTabShell({ list });
      if (typeof selected?.scrollIntoView !== "function") return;
      const style = getComputedStyle(list);
      const paddedWidth =
        list.clientWidth -
        parseFloat(style.scrollPaddingLeft) -
        parseFloat(style.scrollPaddingRight);
      selected.scrollIntoView({
        inline: selected.getBoundingClientRect().width > paddedWidth ? "center" : "nearest",
        block: "nearest",
        behavior: smooth && !reducedMotion ? "smooth" : "auto"
      });
    };
    keepSelectedVisible(true);
    let focusFrame: number | undefined;
    const keepFocusedVisible = () => {
      if (focusFrame !== undefined) cancelAnimationFrame(focusFrame);
      focusFrame = requestAnimationFrame(() => keepSelectedVisible(false));
    };
    list.addEventListener("focusin", keepFocusedVisible);
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(() => keepSelectedVisible(false));
    observer?.observe(list);
    for (const tab of documentTabShells({ list })) observer?.observe(tab);
    return () => {
      observer?.disconnect();
      list.removeEventListener("focusin", keepFocusedVisible);
      if (focusFrame !== undefined) cancelAnimationFrame(focusFrame);
    };
  }, [selectedId, tabs.length, reducedMotion]);

  useEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    const frame = requestAnimationFrame(() => {
      scroller.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedId, tabs.length]);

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
    <div {...layout} className={`${layout.className} doc-tabs`}>
      <EdgeScroll
        ref={attach}
        horizontal
        protect={() => {
          const list = scroller.current;
          return list ? selectedDocumentTabShell({ list }) : undefined;
        }}
        className="doc-tabs__list arden-pill-tabs"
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
              skin="arden-pill-tab"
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
                      place: selected ? undefined : "over",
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
              {field !== undefined && <div className="doc-tab__field">{field}</div>}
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
        className="doc-tab__button arden-tab arden-pill-tab"
        aria-selected={selected}
        aria-controls={tab.panelId}
        tabIndex={selected ? 0 : -1}
        disabled={disabled}
        onClick={() => onSelect(tab.id)}
      >
        <span className="arden-tab-content">
          {tab.lead}
          {showLabel && (
            <span ref={labelRef} className="arden-tab-label">
              {tab.label}
            </span>
          )}
          {tab.trail}
        </span>
      </button>
    </Tooltip>
  );
}
