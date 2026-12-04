import { create } from "zustand";
import { closeTaskPeek } from "@/stores/tasks";

export const useSpacePanelStore = create<{
  readonly spaceKey: string | null;
}>(() => ({
  spaceKey: null
}));

export function toggleSpacePanel(spaceKey: string): void {
  const open = useSpacePanelStore.getState().spaceKey === spaceKey;
  if (!open) closeTaskPeek();
  useSpacePanelStore.setState({ spaceKey: open ? null : spaceKey });
}

export function openSpacePanel(spaceKey: string): void {
  closeTaskPeek();
  useSpacePanelStore.setState({ spaceKey });
}

export function closeSpacePanel(): void {
  useSpacePanelStore.setState({ spaceKey: null });
}
