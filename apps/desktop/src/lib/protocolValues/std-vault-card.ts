import type { CardField, CardIssue } from "@arden-hq/std/vault-card";

export const CARD_ISSUE = {
  tooLong: "too_long",
  expired: "expired",
  missing: "missing",
  notOneLine: "not_one_line",
  notNumber: "not_number",
  notValid: "not_valid",
  notExpiry: "not_expiry",
  notCode: "not_code"
} as const satisfies Record<string, CardIssue>;

export const CARD_FIELD = {
  number: "number",
  expiry: "expiry",
  securityCode: "securityCode",
  nameOnCard: "nameOnCard",
  billingContactId: "billingContactId"
} as const satisfies Record<string, CardField>;
