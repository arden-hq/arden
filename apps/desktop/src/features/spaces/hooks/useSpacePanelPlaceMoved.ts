import { useState } from "react";
import { useStore } from "@/stores";

export function useSpacePanelPlaceMoved(panelOpen: boolean): boolean {
  const sessionId = useStore((state) => state.currentSessionId);
  const panel = useStore((state) => state.workspace?.panel ?? null);
  const place = JSON.stringify([sessionId, panel]);
  const [openedOver, setOpenedOver] = useState<string | null>(null);
  if (!panelOpen && openedOver !== null) setOpenedOver(null);
  if (panelOpen && openedOver === null) setOpenedOver(place);
  return panelOpen && openedOver !== null && openedOver !== place;
}
