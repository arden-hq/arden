import { useCallback, useRef, useState } from "react";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { Button } from "@/components/ui/Button";
import type { ContextMenuPosition } from "@/components/ui/ContextMenu";
import { DocumentTabs } from "@/components/ui/DocumentTabs";
import { ContextMenuItem } from "@/components/ui/MenuItem";
import { documentTabShells } from "@/components/ui/documentTabGeometry";
import { stem } from "@/features/memory/lib/memoryModel";
import { afterFrames } from "@/lib/dom/schedule";
import { measureCssLength } from "@/lib/motion/boardMotion";
import { useAfterLayout, useResizeObserver } from "@/lib/react/observeLayout";
import { useEventListener } from "@/lib/react/useEventListener";
import { useOncePerFrame } from "@/lib/react/useFrames";
import { useShortcut } from "@/lib/shell/shortcutLayer";

export function MemoryDocumentTabs({
  paths,
  titleForPath,
  activeIndex,
  disabled = false,
  onSelect,
  onClose,
  onOpenContextMenu
}: {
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
}): React.JSX.Element {
  const label = (path: string) => titleForPath?.(path) ?? stem(path);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState({ overflowing: false, hiddenCount: 0 });
  const [menuOpen, setMenuOpen] = useState(false);
  const tokensRef = useRef<{ gap: number; minWidth: number; instrumentGap: number } | null>(null);
  const pathsSignature = paths.join("\u0000");

  const updateOverflow = useCallback(() => {
    const root = rootRef.current;
    const list = listRef.current;
    if (!root || !list) return;
    if (!tokensRef.current) {
      tokensRef.current = {
        gap: measureCssLength("--space-1", root),
        minWidth: measureCssLength("--tab-overflow-min-width", root),
        instrumentGap: measureCssLength("--instrument-layout-gap", root)
      };
    }
    const { gap, minWidth, instrumentGap } = tokensRef.current;
    const tabs = documentTabShells({ list });
    const natural =
      tabs.reduce((sum, tab) => sum + tab.getBoundingClientRect().width, 0) +
      gap * Math.max(0, tabs.length - 1);
    const instruments = root.closest(".memory-ws")?.querySelector<HTMLElement>(".mw-instruments");
    const available = Math.max(
      minWidth,
      (instruments?.getBoundingClientRect().left ?? window.innerWidth) -
        root.getBoundingClientRect().left -
        instrumentGap
    );
    const overflowing = natural > available;
    const width = `${overflowing ? Math.round(available) : Math.ceil(natural)}px`;
    if (root.style.width !== width) root.style.width = width;
    if (!overflowing) list.scrollLeft = 0;

    const listRect = list.getBoundingClientRect();
    const hiddenCount = overflowing
      ? tabs.filter((tab) => {
          const r = tab.getBoundingClientRect();
          return r.right <= listRect.left + 0.5 || r.left >= listRect.right - 0.5;
        }).length
      : 0;
    setOverflow((cur) =>
      cur.overflowing === overflowing && cur.hiddenCount === hiddenCount
        ? cur
        : { overflowing, hiddenCount }
    );
    if (!overflowing || hiddenCount === 0) setMenuOpen(false);
  }, []);

  const overflowFrame = useOncePerFrame(updateOverflow);
  const schedule = overflowFrame.request;
  const deps = [pathsSignature, updateOverflow, schedule];

  useAfterLayout(() => {
    if (!rootRef.current || !listRef.current) return;
    const cancel = afterFrames(1, updateOverflow);
    return () => {
      cancel();
      overflowFrame.cancel();
    };
  }, deps);
  useResizeObserver(
    () => {
      const root = rootRef.current;
      return root && listRef.current
        ? [
            root,
            listRef.current,
            root.closest(".memory-ws")?.querySelector<HTMLElement>(".mw-instruments")
          ]
        : [];
    },
    schedule,
    deps,
    { beforePaint: true }
  );
  useEventListener(listRef, "scroll", schedule, { passive: true });
  useEventListener(window, "resize", schedule);
  useAfterLayout(() => afterFrames(1, updateOverflow), [activeIndex, paths.length, updateOverflow]);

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
        menuSize="narrow"
      >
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
