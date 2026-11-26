import type { GoogleServiceId, googleDecoders } from "@arden-hq/protocol/google";

export const GOOGLE_AUTHORIZATION_STATUS = { ready: "ready", needsAuth: "needs_auth" } as const;

export const GOOGLE_SERVICE_ID = {
  gmail: "gmail",
  calendar: "calendar",
  googleDrive: "google_drive"
} as const satisfies Record<string, GoogleServiceId>;

export const GOOGLE_CLIENT_REPLACEMENT_STATUS = {
  ready: "ready",
  blocked: "blocked"
} as const satisfies Record<string, ReturnType<typeof googleDecoders.replacement>["status"]>;
