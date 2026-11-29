const suppressedPrimarySessionIds = new Set<string>();

export function suppressPrimarySession(sessionId: string): void {
  suppressedPrimarySessionIds.add(sessionId);
}

export function releasePrimarySession(sessionId: string): void {
  suppressedPrimarySessionIds.delete(sessionId);
}

export function isPrimarySessionSuppressed(sessionId: string): boolean {
  return suppressedPrimarySessionIds.has(sessionId);
}
