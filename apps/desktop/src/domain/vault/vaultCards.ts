import {
  cardBrand,
  cardDigits,
  cardFieldIssue,
  securityCodeLength,
  type CardField,
  type CardIssue
} from "@arden-hq/std/vault-card";

/**
 * The pure parts of the Vault's cards, for the Settings dialog: what the fields accept, what each
 * says when it refuses, and what a row shows. The rules live in `@arden-hq/std/vault-card`, which
 * the main process checks again; the number and the security code never come back from it.
 */

/** The dialog's fields as typed. An edit has only Expires, Name on card and Billing address. */
export type CardForm = Readonly<Record<CardField, string>>;

/** The fields that an edit may change. */
const CARD_EDIT_FIELDS = ["expiry", "nameOnCard", "billingContactId"] as const;

/** The label each field has in the dialog. */
export const CARD_FIELD_LABEL: Readonly<Record<CardField, string>> = {
  number: "Card number",
  expiry: "Expires",
  securityCode: "Security code",
  nameOnCard: "Name on card",
  billingContactId: "Billing address"
};

/** Blank for a new card; the saved expiry, name and billing address for an edit. */
export const cardForm = (saved?: SavedVaultCard): CardForm => ({
  number: "",
  expiry: saved?.expiry ?? "",
  securityCode: "",
  nameOnCard: saved?.nameOnCard ?? "",
  billingContactId: saved?.billingContactId ?? ""
});

export type CardFormRead =
  | { readonly kind: "incomplete" }
  | { readonly kind: "unchanged" }
  | {
      readonly kind: "refused";
      /** Every refused field's message, so the dialog shows each one, not only the first. */
      readonly messages: Readonly<Partial<Record<CardField, string>>>;
    }
  | { readonly kind: "ready"; readonly card: CardForm };

/**
 * A new card is ready once every field but the billing address is filled and reads; an edit, once
 * Expires and Name on card read and something differs from the saved card.
 */
export function readCardForm(form: CardForm, now: Date, saved?: SavedVaultCard): CardFormRead {
  const fields: readonly CardField[] =
    saved === undefined
      ? ["number", "expiry", "securityCode", "nameOnCard", "billingContactId"]
      : CARD_EDIT_FIELDS;
  const issues = fields.flatMap((field) => {
    const issue = cardFieldIssue(field, form[field], { number: form.number, now });
    return issue === undefined ? [] : [[field, issue] as const];
  });
  const messages = Object.fromEntries(
    issues.flatMap(([field, issue]) =>
      issue === "missing" ? [] : [[field, issueText(field, issue, form.number)]]
    )
  );
  if (Object.keys(messages).length > 0) return { kind: "refused", messages };
  if (issues.length > 0) return { kind: "incomplete" };
  if (
    saved !== undefined &&
    CARD_EDIT_FIELDS.every((field) => form[field] === cardForm(saved)[field])
  )
    return { kind: "unchanged" };
  return { kind: "ready", card: form };
}

function issueText(field: CardField, issue: Exclude<CardIssue, "missing">, number: string): string {
  switch (issue) {
    case "not_number":
      return "Use the 12 to 19 digits on the card.";
    case "not_valid":
      return field === "billingContactId"
        ? "Pick one of your saved contact details."
        : "This is not a valid card number. Check the digits.";
    case "not_expiry":
      return "Use the month and year, such as 08/28.";
    case "expired":
      return "This card has expired.";
    case "not_code": {
      const length = securityCodeLength(cardBrand(cardDigits(number.trim()) ?? ""));
      return `Use the ${length} digits of the security code.`;
    }
    case "too_long":
      return `${CARD_FIELD_LABEL[field]} is at most 128 characters.`;
    case "not_one_line":
      return `${CARD_FIELD_LABEL[field]} is one line.`;
  }
}

/** Under a card's title: "Expires 08/28". */
export const cardSub = (card: SavedVaultCard): string => `Expires ${card.expiry}`;

/** What the add dialog says when the number is saved already. */
export const CARD_EXISTS = "This card is already saved.";

/** The Billing address choices: None, then each saved contact as "Alex Morgan, 12 Marsh Lane, Bristol". */
export const billingChoices = (
  contacts: readonly SavedVaultContact[]
): ReadonlyArray<{ value: string; label: string }> => [
  { value: "", label: "None" },
  ...contacts.map((contact) => ({
    value: contact.id,
    label: [contact.name, contact.addressLine1, contact.city]
      .filter((part) => part !== undefined && part.length > 0)
      .join(", ")
  }))
];
