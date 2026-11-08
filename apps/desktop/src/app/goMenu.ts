import { useEffect, useMemo, useRef } from "react";
import {
  goBack,
  goForward,
  navigateHome,
  navigateToSpace,
  navigateToPanel
} from "@/actions/navigation";
import { goBridge } from "@/lib/desktop/bridge";
import { hasBlockingOverlay } from "@/lib/dom/overlayStack";
import { useStore } from "@/stores";

export function useGoMenu(): void {
  const overview = useStore((s) => s.spaces.overview);

  useEffect(() => goBridge()?.onNavigate(go), []);

  const spaces = useMemo(
    () =>
      (overview?.spaces ?? []).map((space) => ({
        key: space.key,
        title: space.title
      })),
    [overview]
  );

  const sent = useRef<string | undefined>(undefined);
  useEffect(() => {
    const key = JSON.stringify(spaces);
    if (key === sent.current) return;
    sent.current = key;
    goBridge()?.setSpaces(spaces);
  }, [spaces]);
}

function go(action: unknown): void {
  if (typeof action !== "object" || action === null || !("kind" in action)) return;
  switch (action.kind) {
    case "home":
      void navigateHome();
      return;
    case "space":
      if ("key" in action && typeof action.key === "string") void navigateToSpace(action.key);
      return;
    case "place":
      if ("place" in action && isPlace(action.place)) void navigateToPanel(action.place);
      return;
    case "back":
      if (!hasBlockingOverlay()) void goBack();
      return;
    case "forward":
      if (!hasBlockingOverlay()) void goForward();
      return;
  }
}

const isPlace = (value: unknown): value is "automations" | "memory" =>
  value === "automations" || value === "memory";
