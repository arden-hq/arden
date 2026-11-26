import { useRef, useState, type RefObject } from "react";
import { useEventListener } from "@/lib/react/useEventListener";
import { useResizeObserver } from "@/lib/react/observeLayout";
import { useLatest } from "@/lib/react/useLatest";

export function useInstrumentsFit(
  layoutRef: RefObject<HTMLDivElement | null>,
  tabCount: number
): { collapsed: boolean; toggle: () => void } {
  const [collapsed, setCollapsed] = useState(false);
  const collapsedRef = useLatest(collapsed);
  const collapsedByFit = useRef(false);
  const fitOverride = useRef(false);

  const syncInstrumentFit = () => {
    const root = layoutRef.current;
    if (!root) return;
    const tabStrip = root.querySelector<HTMLElement>(".mw-tab-strip");
    const instruments = root.querySelector<HTMLElement>(".mw-instruments");
    const instrumentItems = root.querySelector<HTMLElement>(".mw-instrument-items");
    const instrumentCollapse = root.querySelector<HTMLElement>(".mw-instrument-collapse");
    if (!tabStrip || !instruments || !instrumentItems || !instrumentCollapse) return;

    const rootFontSize =
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const instrumentStyle = getComputedStyle(instruments);
    const cssLength = (name: string) => {
      const value = instrumentStyle.getPropertyValue(name).trim();
      return value.endsWith("rem")
        ? Number.parseFloat(value) * rootFontSize
        : Number.parseFloat(value);
    };
    const measuredInstrumentWidth = Math.ceil(
      instrumentItems.scrollWidth +
        instrumentCollapse.offsetWidth +
        cssLength("--selection-track-gap") +
        cssLength("--selection-track-padding") * 2
    );
    if (Number.isFinite(measuredInstrumentWidth)) {
      root.style.setProperty("--memory-instrument-expanded-width", `${measuredInstrumentWidth}px`);
    }
    const expandedRoomValue = getComputedStyle(root)
      .getPropertyValue("--instrument-expanded-room")
      .trim();
    const expandedRoom = expandedRoomValue.endsWith("rem")
      ? Number.parseFloat(expandedRoomValue) * rootFontSize
      : Number.parseFloat(expandedRoomValue);
    if (!Number.isFinite(expandedRoom)) return;

    const shouldFitCollapse =
      instruments.getBoundingClientRect().right - tabStrip.getBoundingClientRect().left <
      expandedRoom;
    if (!shouldFitCollapse) fitOverride.current = false;

    if (shouldFitCollapse && !fitOverride.current && !collapsedRef.current) {
      collapsedByFit.current = true;
      collapsedRef.current = true;
      setCollapsed(true);
    } else if (!shouldFitCollapse && collapsedRef.current && collapsedByFit.current) {
      collapsedByFit.current = false;
      collapsedRef.current = false;
      setCollapsed(false);
    }
  };

  useResizeObserver(
    () => {
      const root = layoutRef.current;
      if (!root) return [];
      return [
        root,
        ...root.querySelectorAll<HTMLElement>(".mw-instrument-items, .mw-instrument-collapse")
      ];
    },
    syncInstrumentFit,
    [collapsed, collapsedRef, layoutRef, tabCount],
    { beforePaint: true, immediate: true }
  );
  useEventListener(window, "resize", syncInstrumentFit, { beforePaint: true });

  const toggle = () => {
    if (collapsed && collapsedByFit.current) {
      fitOverride.current = true;
    } else if (!collapsed) {
      fitOverride.current = false;
    }
    collapsedByFit.current = false;
    collapsedRef.current = !collapsed;
    setCollapsed(!collapsed);
  };

  return { collapsed, toggle };
}
