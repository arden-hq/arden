import type { ContactIssue } from "@arden-hq/std/vault-contact";

export const AMOUNT_READ_KIND = { ok: "ok", refused: "refused" } as const;

export const CONTACT_ISSUE = {
  tooLong: "too_long",
  missing: "missing",
  notOneLine: "not_one_line",
  notEmail: "not_email",
  notPhone: "not_phone"
} as const satisfies Record<string, ContactIssue>;
