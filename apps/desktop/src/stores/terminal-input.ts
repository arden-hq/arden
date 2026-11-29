import { create } from "zustand";

interface TerminalInputRequest {
  readonly sessionId: string;
  readonly text: string;
}

export const useTerminalInputStore = create<{ readonly request: TerminalInputRequest | null }>(
  () => ({ request: null })
);

export function requestTerminalInput(request: TerminalInputRequest): void {
  useTerminalInputStore.setState({ request });
}

export function takeTerminalInput(sessionId: string): string | undefined {
  const { request } = useTerminalInputStore.getState();
  if (request === null || request.sessionId !== sessionId) return undefined;
  useTerminalInputStore.setState({ request: null });
  return request.text;
}

export const useTerminalToggleStore = create<{ readonly presses: number }>(() => ({ presses: 0 }));

export function requestTerminalToggle(): void {
  useTerminalToggleStore.setState((state) => ({ presses: state.presses + 1 }));
}
