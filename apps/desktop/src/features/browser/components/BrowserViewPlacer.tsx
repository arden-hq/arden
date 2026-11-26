import { useOncePerFrame } from "@/lib/react/useFrames";
import { oncePerFrame } from "@/lib/dom/schedule";
import { useMemo, useRef } from "react";
import { useMirror } from "@/lib/react/useMirror";
import { browserBridge } from "@/lib/desktop/bridge";
import { onThemeChange } from "@/lib/theme/themeChanges";
import { readCursorTheme, sameCursorTheme } from "../lib/cursorTheme";
import { usePaneFrozen } from "../lib/paneFreeze";
import { chordEvent, hideSurface, toBrowserPlacements } from "../lib/placements";
import { useViewportPlacements } from "../lib/viewportRect";
import { useSubscription } from "@/lib/react/useSubscription";

export function BrowserViewPlacer({ autoScale }: { autoScale: boolean }): null {
  const placed = useViewportPlacements();
  const paneFrozen = usePaneFrozen();
  const sentFrozen = useRef(false);
  const latest = useRef<BrowserPlacement[]>([]);
  const frame = useOncePerFrame(() => browserBridge().setPlacements(latest.current));

  const placements = useMemo(
    () =>
      paneFrozen
        ? hideSurface(toBrowserPlacements(placed, { autoScale }), "pane")
        : toBrowserPlacements(placed, { autoScale }),
    [placed, autoScale, paneFrozen]
  );
  useMirror(
    placements,
    (next) => {
      latest.current = next;
      if (paneFrozen !== sentFrozen.current) {
        sentFrozen.current = paneFrozen;
        frame.cancel();
        browserBridge().setPlacements(next);
        return;
      }
      frame.request();
    },
    { restartOn: [paneFrozen, frame] }
  );

  const pageShown = placed.length > 0;
  const sentTheme = useRef<BrowserCursorTheme | null>(null);
  const themeChanged = useRef(true);
  useSubscription(
    () =>
      onThemeChange(() => {
        themeChanged.current = true;
      }),
    []
  );
  useSubscription(() => {
    if (!pageShown) return;
    const send = () => {
      if (!themeChanged.current) return;
      themeChanged.current = false;
      const theme = readCursorTheme();
      if (sameCursorTheme(sentTheme.current, theme)) return;
      sentTheme.current = theme;
      browserBridge().setCursorTheme(theme);
    };
    send();
    const queued = oncePerFrame(send);
    const stop = onThemeChange(queued.request);
    return () => {
      stop();
      queued.cancel();
    };
  }, [pageShown]);

  useSubscription(
    () =>
      browserBridge().onChord((chord) => {
        (document.activeElement ?? document.body).dispatchEvent(chordEvent(chord));
      }),
    []
  );

  return null;
}
