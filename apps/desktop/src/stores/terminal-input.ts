import { create } from "zustand";

export const useTerminalToggleStore = create<{ readonly presses: number }>(() => ({ presses: 0 }));

export function requestTerminalToggle(): void {
  useTerminalToggleStore.setState((state) => ({ presses: state.presses + 1 }));
}
