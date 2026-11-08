export function approvalControls(approval: {
  readonly source?: string | undefined;
  readonly decision_delivery?: string | undefined;
}): { extras: boolean } {
  return {
    extras: approval.source !== "deferred" && approval.decision_delivery !== "deferred"
  };
}
