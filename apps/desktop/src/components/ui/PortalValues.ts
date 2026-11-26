export const PORTAL_TARGET = { app: "app", body: "body" } as const;

export type PortalTarget = (typeof PORTAL_TARGET)[keyof typeof PORTAL_TARGET];
