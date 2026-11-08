export type HomeChange =
  | "invalidate"
  | "refresh"
  | { kind: "task"; itemId: string }
  | { kind: "question"; questionId: string };
const listeners = new Set<(change: HomeChange) => void>();
export function invalidateHomeLetter(change: HomeChange = "invalidate"): void {
  for (const listener of listeners) listener(change);
}

export function subscribeHomeChanges(listener: (change: HomeChange) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
