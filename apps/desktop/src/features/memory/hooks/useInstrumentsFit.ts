import { useRef, useState, type RefObject } from "react";
import { measureCssLength } from "@/lib/motion/boardMotion";
import { useResizeObserver } from "@/lib/react/observeLayout";
import { useEventListener } from "@/lib/react/useEventListener";
import { useLatest } from "@/lib/react/useLatest";

export function useInstrumentsFit(
  layoutRef: RefObject<HTMLDivElement | null>,
  mounted: boolean
): {
  collapsed: boolean;
  toggle: () => void;
} {
  const [collapsed, setCollapsed] = useState(false);
  const collapsedRef = useLatest(collapsed);
  const collapsedByFit = useRef(false);
  const fitOverride = useRef(false);
  const lastWidth = useRef<number | null>(null);

  const sync = () => {
    const root = layoutRef.current;
    if (!root) return;
    const tabStrip = root.querySelector<HTMLElement>(".mw-tab-strip");
    const instruments = root.querySelector<HTMLElement>(".mw-instruments");
    const items = root.querySelector<HTMLElement>(".mw-instrument-items");
    const collapseBtn = root.querySelector<HTMLElement>(".mw-instrument-collapse");
    if (!tabStrip || !instruments || !items || !collapseBtn) return;

    const width = Math.ceil(
      items.scrollWidth +
        collapseBtn.offsetWidth +
        measureCssLength("--selection-track-gap", instruments) +
        measureCssLength("--selection-track-padding", instruments) * 2
    );
    const rootFontSize =
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const rawRoom = getComputedStyle(root).getPropertyValue("--instrument-expanded-room").trim();
    const room = rawRoom.endsWith("rem")
      ? Number.parseFloat(rawRoom) * rootFontSize
      : Number.parseFloat(rawRoom);
    const availableRoom =
      instruments.getBoundingClientRect().right - tabStrip.getBoundingClientRect().left;

    if (Number.isFinite(width) && lastWidth.current !== width) {
      lastWidth.current = width;
      root.style.setProperty("--memory-instrument-expanded-width", `${width}px`);
    }

    if (!Number.isFinite(room)) return;

    const shouldCollapse = availableRoom < room;
    if (!shouldCollapse) fitOverride.current = false;
    if (shouldCollapse && !fitOverride.current && !collapsedRef.current) {
      collapsedByFit.current = true;
      collapsedRef.current = true;
      setCollapsed(true);
    } else if (!shouldCollapse && collapsedRef.current && collapsedByFit.current) {
      collapsedByFit.current = false;
      collapsedRef.current = false;
      setCollapsed(false);
    }
  };

  useResizeObserver(
    () => {
      const root = layoutRef.current;
      return root
        ? [
            root,
            ...root.querySelectorAll<HTMLElement>(".mw-instrument-items, .mw-instrument-collapse")
          ]
        : [];
    },
    sync,
    [collapsedRef, layoutRef, mounted],
    { beforePaint: true, immediate: true }
  );
  useEventListener(window, "resize", sync, { beforePaint: true });

  return {
    collapsed,
    toggle: () => {
      if (collapsed && collapsedByFit.current) fitOverride.current = true;
      else if (!collapsed) fitOverride.current = false;
      collapsedByFit.current = false;
      collapsedRef.current = !collapsed;
      setCollapsed(!collapsed);
    }
  };
}
