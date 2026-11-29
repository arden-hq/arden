type AppNavigationFailureReason = "unavailable" | "resolve_failed" | "cancelled";

export type AppNavigationResult =
  | { ok: true }
  | { ok: false; error: string; reason?: AppNavigationFailureReason };
