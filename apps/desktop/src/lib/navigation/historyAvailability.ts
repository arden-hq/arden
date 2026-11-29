import { appHistory } from "@/lib/navigation/appHistory";

const CAN_BACK = 1;
const CAN_FORWARD = 2;
const historyListeners = new Set<() => void>();
let historySnapshot = 0;

export function publishHistory(): void {
  const next = (appHistory.canBack ? CAN_BACK : 0) | (appHistory.canForward ? CAN_FORWARD : 0);
  if (next === historySnapshot) return;
  historySnapshot = next;
  for (const listener of historyListeners) listener();
}

export function subscribeToHistory(listener: () => void): () => void {
  historyListeners.add(listener);
  return () => {
    historyListeners.delete(listener);
  };
}

export function getHistorySnapshot(): number {
  return historySnapshot;
}

interface HistoryAvailability {
  readonly canBack: boolean;
  readonly canForward: boolean;
}

export function readHistoryAvailability(snapshot: number): HistoryAvailability {
  return {
    canBack: (snapshot & CAN_BACK) !== 0,
    canForward: (snapshot & CAN_FORWARD) !== 0
  };
}
