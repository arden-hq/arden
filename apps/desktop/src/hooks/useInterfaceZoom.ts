import { useEffect, useState } from "react";
import { windowBridge } from "@/lib/desktop/bridge";

export const INTERFACE_SIZE_RANGE = { min: 80, max: 120, step: 5 } as const;

/** Chromium's zoom level for a factor: 0 is 100%, each step of 1 is 20%. */
const levelOf = (percent: number): number => Math.log(percent / 100) / Math.log(1.2);

/** The window's interface size in percent, followed through Cmd+= / Cmd+-
 *  (each zoom change resizes the CSS viewport), and a setter for the
 *  Settings row. */
export function useInterfaceZoom(): { percent: number; setPercent: (percent: number) => void } {
  const [percent, setPercentState] = useState(100);

  useEffect(() => {
    let active = true;
    const read = () =>
      void windowBridge()
        .syncZoom()
        .then((factor) => {
          if (active) setPercentState(Math.round(factor * 100));
        });
    read();
    window.addEventListener("resize", read);
    return () => {
      active = false;
      window.removeEventListener("resize", read);
    };
  }, []);

  const setPercent = (next: number) => {
    setPercentState(next);
    void windowBridge()
      .setZoomLevel(levelOf(next))
      .then((factor) => setPercentState(Math.round(factor * 100)));
  };

  return { percent, setPercent };
}
