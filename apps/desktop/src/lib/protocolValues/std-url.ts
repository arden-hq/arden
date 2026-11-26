export const PUBLIC_WEB_URL_KIND = { ok: "ok", refused: "refused" } as const;

export const WEB_URL_ISSUE = {
  invalid: "invalid",
  credentials: "credentials",
  scheme: "scheme",
  tooLong: "too_long"
} as const;

export const SERVER_URL_ISSUE = {
  invalid: "invalid",
  credentials: "credentials",
  fragment: "fragment",
  insecure: "insecure"
} as const;
