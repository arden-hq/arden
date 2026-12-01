import { create } from "zustand";
import { closeTaskPeek } from "@/stores/tasks";

export type SpacePanelTab = "general" | "chats" | "tasks" | "automations";

export const useSpacePanelStore = create<{
  readonly spaceKey: string | null;
  readonly requestedTab: SpacePanelTab | null;
}>(() => ({
  spaceKey: null,
  requestedTab: null
}));

export function toggleSpacePanel(spaceKey: string): void {
  const open = useSpacePanelStore.getState().spaceKey === spaceKey;
  if (!open) closeTaskPeek();
  useSpacePanelStore.setState({ spaceKey: open ? null : spaceKey, requestedTab: null });
}

export function openSpacePanel(spaceKey: string, tab?: SpacePanelTab): void {
  closeTaskPeek();
  useSpacePanelStore.setState({ spaceKey, requestedTab: tab ?? null });
}

export function consumeSpacePanelTab(): void {
  if (useSpacePanelStore.getState().requestedTab !== null)
    useSpacePanelStore.setState({ requestedTab: null });
}

export function closeSpacePanel(): void {
  useSpacePanelStore.setState({ spaceKey: null, requestedTab: null });
}
