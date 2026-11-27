type AppNavigationFailureReason = "unavailable" | "resolve_failed";

export type AppNavigationResult =
  | { ok: true }
  | { ok: false; error: string; reason?: AppNavigationFailureReason };
