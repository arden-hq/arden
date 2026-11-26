import { useMemo } from "react";
import { goBack, goForward, navigateToSpace, navigateToPanel } from "@/actions/navigation";
import { goBridge } from "@/lib/desktop/bridge";
import { hasBlockingOverlay } from "@/lib/dom/overlayStack";
import { useStore } from "@/stores";
import { useSubscription } from "@/lib/react/useSubscription";
import { useMirror } from "@/lib/react/useMirror";
import { WORKSPACE_PANEL } from "@/stores/workspace";

type GoActionKind = "space" | "place" | "back" | "forward";
const GO_ACTION_KIND: { readonly [Kind in GoActionKind]: Kind } = {
  space: "space",
  place: "place",
  back: "back",
  forward: "forward"
};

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
    case GO_ACTION_KIND.space:
      if ("key" in action && typeof action.key === "string") void navigateToSpace(action.key);
      return;
    case GO_ACTION_KIND.place:
      if ("place" in action && isPlace(action.place)) void navigateToPanel(action.place);
      return;
    case GO_ACTION_KIND.back:
      if (!hasBlockingOverlay()) void goBack();
      return;
    case GO_ACTION_KIND.forward:
      if (!hasBlockingOverlay()) void goForward();
      return;
  }
}

const isPlace = (
  value: unknown
): value is typeof WORKSPACE_PANEL.automations | typeof WORKSPACE_PANEL.memory =>
  value === WORKSPACE_PANEL.automations || value === WORKSPACE_PANEL.memory;
