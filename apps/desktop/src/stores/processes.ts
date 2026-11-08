import { create } from "zustand";

export const useProcessesStore = create<{ readonly open: boolean }>(() => ({ open: false }));

export function openProcesses(): void {
  useProcessesStore.setState({ open: true });
}
