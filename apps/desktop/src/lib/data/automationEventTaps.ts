import type { AutomationEvent } from "@/api/automationEvents";

const listeners = new Set<(event: AutomationEvent) => void>();

export function publishAutomationEvent(event: AutomationEvent): void {
  for (const listener of listeners) listener(event);
}

export function subscribeAutomationEvents(listener: (event: AutomationEvent) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
