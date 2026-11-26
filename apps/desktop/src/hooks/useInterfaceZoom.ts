import { useState } from "react";
import { windowBridge } from "@/lib/desktop/bridge";
import { useEventListener } from "@/lib/react/useEventListener";
import { useOnMount } from "@/lib/react/useOnMount";

export const INTERFACE_SIZE_RANGE = { min: 80, max: 120, step: 5 } as const;

const CHROMIUM_ZOOM_FACTOR_PER_LEVEL = 1.2;

const chromiumZoomLevelOf = (percent: number): number =>
  Math.log(percent / 100) / Math.log(CHROMIUM_ZOOM_FACTOR_PER_LEVEL);

export function useInterfaceZoom(): { percent: number; setPercent: (percent: number) => void } {
  const [percent, setPercentState] = useState(100);

  const read = () =>
    void windowBridge()
      .syncZoom()
      .then((factor) => setPercentState(Math.round(factor * 100)));
  useOnMount(read);
  useEventListener(window, "resize", read);

  const setPercent = (next: number) => {
    setPercentState(next);
    void windowBridge()
      .setZoomLevel(chromiumZoomLevelOf(next))
      .then((factor) => setPercentState(Math.round(factor * 100)));
  };

  return { percent, setPercent };
}
