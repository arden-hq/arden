export const APP_NAVIGATION_FAILURE_REASON = {
  unavailable: "unavailable",
  resolveFailed: "resolve_failed"
} as const;
type AppNavigationFailureReason =
  (typeof APP_NAVIGATION_FAILURE_REASON)[keyof typeof APP_NAVIGATION_FAILURE_REASON];

export type AppNavigationResult =
  | { ok: true }
  | { ok: false; error: string; reason?: AppNavigationFailureReason };
