import {
  cardBrand,
  cardDigits,
  cardFieldIssue,
  securityCodeLength,
  type CardField,
  type CardIssue
} from "@arden-hq/std/vault-card";
import { CARD_FIELD, CARD_ISSUE } from "@/lib/protocolValues/std-vault-card";

export const VAULT_FORM_READ_KIND = {
  ready: "ready",
  refused: "refused",
  incomplete: "incomplete",
  unchanged: "unchanged"
} as const;

export type CardForm = Readonly<Record<CardField, string>>;

const CARD_EDIT_FIELDS = ["expiry", "nameOnCard", "billingContactId"] as const;

export const CARD_FIELD_LABEL: Readonly<Record<CardField, string>> = {
  number: "Card number",
  expiry: "Expires",
  securityCode: "Security code",
  nameOnCard: "Name on card",
  billingContactId: "Billing address"
};

export const cardForm = (saved?: SavedVaultCard): CardForm => ({
  number: "",
  expiry: saved?.expiry ?? "",
  securityCode: "",
  nameOnCard: saved?.nameOnCard ?? "",
  billingContactId: saved?.billingContactId ?? ""
});

export type CardFormRead =
  | { readonly kind: typeof VAULT_FORM_READ_KIND.incomplete }
  | { readonly kind: typeof VAULT_FORM_READ_KIND.unchanged }
  | {
      readonly kind: typeof VAULT_FORM_READ_KIND.refused;
      readonly messages: Readonly<Partial<Record<CardField, string>>>;
    }
  | { readonly kind: typeof VAULT_FORM_READ_KIND.ready; readonly card: CardForm };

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
      issue === CARD_ISSUE.missing ? [] : [[field, issueText(field, issue, form.number)]]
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

function issueText(
  field: CardField,
  issue: Exclude<CardIssue, typeof CARD_ISSUE.missing>,
  number: string
): string {
  switch (issue) {
    case CARD_ISSUE.notNumber:
      return "Use the 12 to 19 digits on the card.";
    case CARD_ISSUE.notValid:
      return field === CARD_FIELD.billingContactId
        ? "Pick one of your saved contact details."
        : "This is not a valid card number. Check the digits.";
    case CARD_ISSUE.notExpiry:
      return "Use the month and year, such as 08/28.";
    case CARD_ISSUE.expired:
      return "This card has expired.";
    case CARD_ISSUE.notCode: {
      const length = securityCodeLength(cardBrand(cardDigits(number.trim()) ?? ""));
      return `Use the ${length} digits of the security code.`;
    }
    case CARD_ISSUE.tooLong:
      return `${CARD_FIELD_LABEL[field]} is at most 128 characters.`;
    case CARD_ISSUE.notOneLine:
      return `${CARD_FIELD_LABEL[field]} is one line.`;
  }
}

export const cardSub = (card: SavedVaultCard): string => `Expires ${card.expiry}`;

export const CARD_EXISTS = "This card is already saved.";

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
