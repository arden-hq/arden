import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useShortcut } from "@/lib/shell/shortcutLayer";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { Button } from "@/components/ui/Button";
import { DocumentTabs } from "@/components/ui/DocumentTabs";
import { documentTabShells } from "@/components/ui/documentTabGeometry";
import type { ContextMenuPosition } from "@/components/ui/ContextMenu";
import { ContextMenuItem } from "@/components/ui/MenuItem";
import { stem } from "@/features/memory/lib/workspaceTree";
import { measureCssLength } from "@/lib/motion/boardMotion";

interface MemoryDocumentTabsProps {
  paths: readonly string[];
  titleForPath?: (path: string) => string | undefined;
  activeIndex: number;
  disabled?: boolean;
  onSelect: (index: number) => void;
  onClose: (index: number) => void;
  onOpenContextMenu: (
    index: number,
    path: string,
    trigger: HTMLElement,
    source: ContextMenuPosition["source"],
    x: number,
    y: number
  ) => void;
}

interface TabOverflowState {
  overflowing: boolean;
  hiddenCount: number;
}

const EMPTY_OVERFLOW: TabOverflowState = { overflowing: false, hiddenCount: 0 };

function countFullyHiddenTabs(
  stripRect: Pick<DOMRect, "left" | "right">,
  tabRects: readonly Pick<DOMRect, "left" | "right">[]
) {
  return tabRects.filter(
    (rect) => rect.right <= stripRect.left + 0.5 || rect.left >= stripRect.right - 0.5
  ).length;
}

export function MemoryDocumentTabs({
  paths,
  titleForPath,
  activeIndex,
  disabled = false,
  onSelect,
  onClose,
  onOpenContextMenu
}: MemoryDocumentTabsProps) {
  const label = (path: string) => titleForPath?.(path) ?? stem(path);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState<TabOverflowState>(EMPTY_OVERFLOW);
  const [menuOpen, setMenuOpen] = useState(false);
  const tabTokensRef = useRef<{
    gap: number;
    minWidth: number;
    instrumentGap: number;
  } | null>(null);
  const scheduledFrameRef = useRef<number | null>(null);
  const pathsSignature = paths.join("\u0000");

  const updateOverflow = useCallback(() => {
    const root = rootRef.current;
    const list = listRef.current;
    if (!root || !list) return;
    if (!tabTokensRef.current) {
      const readLength = (name: string) => measureCssLength(name, root);
      tabTokensRef.current = {
        gap: readLength("--space-1"),
        minWidth: readLength("--tab-overflow-min-width"),
        instrumentGap: readLength("--instrument-layout-gap")
      };
    }
    const { gap, minWidth, instrumentGap } = tabTokensRef.current;

    const tabs = documentTabShells({ list });
    const natural =
      tabs.reduce((width, tab) => width + tab.getBoundingClientRect().width, 0) +
      gap * Math.max(0, tabs.length - 1);
    const instruments = root.closest(".memory-ws")?.querySelector<HTMLElement>(".mw-instruments");
    const instrumentsLeft = instruments?.getBoundingClientRect().left ?? window.innerWidth;
    const rootLeft = root.getBoundingClientRect().left;
    const available = Math.max(minWidth, instrumentsLeft - rootLeft - instrumentGap);
    const hasOverflow = natural > available;
    const width = `${hasOverflow ? Math.round(available) : Math.ceil(natural)}px`;

    if (root.style.width !== width) root.style.width = width;
    if (!hasOverflow) list.scrollLeft = 0;

    const listRect = list.getBoundingClientRect();
    const next: TabOverflowState = {
      overflowing: hasOverflow,
      hiddenCount: hasOverflow
        ? countFullyHiddenTabs(
            listRect,
            tabs.map((tab) => tab.getBoundingClientRect())
          )
        : 0
    };
    setOverflow((current) =>
      current.overflowing === next.overflowing && current.hiddenCount === next.hiddenCount
        ? current
        : next
    );
    if (!hasOverflow || next.hiddenCount === 0) setMenuOpen(false);
  }, []);

  // Coalesce scroll/resize/ResizeObserver bursts onto a single rAF: a
  // ResizeObserver delivery on root/list/instruments can itself follow from
  // updateOverflow's own width write, so without this a resize can recurse
  // into multiple synchronous passes per frame.
  const scheduleUpdateOverflow = useCallback(() => {
    if (scheduledFrameRef.current !== null) return;
    scheduledFrameRef.current = window.requestAnimationFrame(() => {
      scheduledFrameRef.current = null;
      updateOverflow();
    });
  }, [updateOverflow]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const list = listRef.current;
    if (!root || !list) return;
    const frame = window.requestAnimationFrame(updateOverflow);
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(scheduleUpdateOverflow);
    observer?.observe(root);
    observer?.observe(list);
    const instruments = root.closest(".memory-ws")?.querySelector<HTMLElement>(".mw-instruments");
    if (instruments) observer?.observe(instruments);
    list.addEventListener("scroll", scheduleUpdateOverflow, { passive: true });
    window.addEventListener("resize", scheduleUpdateOverflow);
    return () => {
      window.cancelAnimationFrame(frame);
      if (scheduledFrameRef.current !== null) {
        window.cancelAnimationFrame(scheduledFrameRef.current);
        scheduledFrameRef.current = null;
      }
      observer?.disconnect();
      list.removeEventListener("scroll", scheduleUpdateOverflow);
      window.removeEventListener("resize", scheduleUpdateOverflow);
    };
  }, [pathsSignature, updateOverflow, scheduleUpdateOverflow]);

  useLayoutEffect(() => {
    const frame = window.requestAnimationFrame(updateOverflow);
    return () => window.cancelAnimationFrame(frame);
  }, [activeIndex, paths.length, updateOverflow]);

  useShortcut("closeMemoryTab", (event) => {
    if (event.defaultPrevented || disabled || paths.length === 0) return false;
    event.preventDefault();
    onClose(activeIndex);
    return true;
  });

  return (
    <div ref={rootRef} className="mw-tab-strip">
      <DocumentTabs
        label="Open pages"
        listRef={listRef}
        disabled={disabled}
        tabs={paths.map((path, index) => ({
          id: path,
          label: label(path),
          domId: `memory-note-tab-${index}`,
          panelId: "memory-note-panel",
          closeLabel: `Close ${label(path)}`
        }))}
        selectedId={paths[activeIndex]}
        onSelect={(path) => onSelect(paths.indexOf(path))}
        onClose={(path) => onClose(paths.indexOf(path))}
        onMenu={(path, at) =>
          onOpenContextMenu(paths.indexOf(path), path, at.trigger, at.source, at.x, at.y)
        }
        after={
          overflow.overflowing ? (
            <Button
              variant="quiet"
              size="xs"
              aria-label={`${overflow.hiddenCount} more open ${overflow.hiddenCount === 1 ? "page" : "pages"}`}
              aria-expanded={menuOpen}
              aria-controls="memory-tab-overflow-menu"
              onClick={() => setMenuOpen((open) => !open)}
            >
              +{overflow.hiddenCount}
            </Button>
          ) : undefined
        }
      />

      <AnchoredPopover
        id="memory-tab-overflow-menu"
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        anchor={rootRef}
        align="end"
        gap={8}
        variant="menu"
        ariaLabel="Open pages"
        cap="min(22rem, calc(100vh - 2rem))"
        className="mw-tab-menu"
      >
        {/* The overflow list is a choice among the open pages, so it says which
            one you are on the way every other menu in the app does: a trailing
            check on that row. The fill stays with the pointer and the roving
            keyboard, which is the only thing that moves. */}
        {paths.map((path, index) => (
          <ContextMenuItem
            key={path}
            tabIndex={-1}
            checked={index === activeIndex}
            onClick={() => {
              onSelect(index);
              setMenuOpen(false);
            }}
          >
            {label(path)}
          </ContextMenuItem>
        ))}
      </AnchoredPopover>
    </div>
  );
}
