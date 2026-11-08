import { useEffect, useRef } from "react";
import { browserBridge } from "@/lib/desktop/bridge";
import { onThemeChange } from "@/lib/theme/themeChanges";
import { readCursorTheme, sameCursorTheme } from "../lib/cursorTheme";
import { usePaneFrozen } from "../lib/paneFreeze";
import { chordEvent, hideSurface, toBrowserPlacements } from "../lib/placements";
import { useViewportPlacements } from "../lib/viewportRect";

const MAC = navigator.userAgent.includes("Macintosh");

/**
 * Tells main where each browser page goes. The pages are native views that
 * main owns, one per live tab; they sit above all page DOM and keep their own
 * keyboard focus. This renders nothing: the surfaces (the pane, the corner
 * preview) publish their rects to the viewport registry, and the latest set
 * goes to main once per frame. A tab that is not listed is hidden there.
 *
 * Also the way back for app shortcuts: a chord pressed while a page held the
 * keyboard arrives here (main took it before the page saw it) and runs as the
 * app's own.
 */
export function BrowserViewPlacer({ autoScale }: { autoScale: boolean }) {
  const placed = useViewportPlacements();
  const paneFrozen = usePaneFrozen();
  const sentFrozen = useRef(false);
  const latest = useRef<BrowserPlacement[]>([]);
  const frame = useRef(0);

  useEffect(() => {
    latest.current = paneFrozen
      ? hideSurface(toBrowserPlacements(placed, { autoScale }), "pane")
      : toBrowserPlacements(placed, { autoScale });
    if (paneFrozen !== sentFrozen.current) {
      sentFrozen.current = paneFrozen;
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      browserBridge().setPlacements(latest.current);
      return;
    }
    if (frame.current !== 0) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      browserBridge().setPlacements(latest.current);
    });
  }, [placed, autoScale, paneFrozen]);
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    },
    []
  );

  const pageShown = placed.length > 0;
  const sentTheme = useRef<BrowserCursorTheme | null>(null);
  const themeChanged = useRef(true);
  useEffect(
    () =>
      onThemeChange(() => {
        themeChanged.current = true;
      }),
    []
  );
  useEffect(() => {
    if (!pageShown) return;
    let queued = 0;
    const send = () => {
      queued = 0;
      if (!themeChanged.current) return;
      themeChanged.current = false;
      const theme = readCursorTheme();
      if (sameCursorTheme(sentTheme.current, theme)) return;
      sentTheme.current = theme;
      browserBridge().setCursorTheme(theme);
    };
    send();
    const stop = onThemeChange(() => {
      if (queued === 0) queued = requestAnimationFrame(send);
    });
    return () => {
      stop();
      cancelAnimationFrame(queued);
    };
  }, [pageShown]);

  useEffect(
    () =>
      browserBridge().onChord((chord) => {
        (document.activeElement ?? document.body).dispatchEvent(chordEvent(chord, { mac: MAC }));
      }),
    []
  );

  return null;
}
