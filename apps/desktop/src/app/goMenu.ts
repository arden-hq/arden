import { useMemo } from "react";
import { goBack, goForward, navigateToSpace, navigateToPanel } from "@/actions/navigation";
import { goBridge } from "@/lib/desktop/bridge";
import { hasBlockingOverlay } from "@/lib/dom/overlayStack";
import { useStore } from "@/stores";
import { useSubscription } from "@/lib/react/useSubscription";
import { useMirror } from "@/lib/react/useMirror";

export function useGoMenu(): void {
  const overview = useStore((s) => s.spaces.overview);

  useSubscription(() => goBridge()?.onNavigate(go), []);

  const spaces = useMemo(
    () =>
      (overview?.spaces ?? []).map((space) => ({
        key: space.key,
        title: space.title
      })),
    [overview]
  );

  useMirror(JSON.stringify(spaces), () => goBridge()?.setSpaces(spaces));
}

function go(action: unknown): void {
  if (typeof action !== "object" || action === null || !("kind" in action)) return;
  switch (action.kind) {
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
