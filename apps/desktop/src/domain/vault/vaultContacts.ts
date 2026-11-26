import {
  CONTACT_FIELD_LABEL,
  CONTACT_FIELDS,
  addressLine,
  contactFieldIssue,
  contactFieldLimit,
  readContact,
  type ContactDetails,
  type ContactField,
  type ContactIssue
} from "@arden-hq/std/vault-contact";
import { AMOUNT_READ_KIND, CONTACT_ISSUE } from "@/lib/protocolValues/std-vault-contact";
import { VAULT_FORM_READ_KIND } from "@/domain/vault/vaultCards";

export type ContactForm = Readonly<Record<ContactField, string>>;

export const contactForm = (saved?: ContactDetails): ContactForm =>
  Object.fromEntries(CONTACT_FIELDS.map((field) => [field, saved?.[field] ?? ""])) as Record<
    ContactField,
    string
  >;

export type ContactFormRead =
  | { readonly kind: typeof VAULT_FORM_READ_KIND.incomplete }
  | { readonly kind: typeof VAULT_FORM_READ_KIND.unchanged }
  | {
      readonly kind: typeof VAULT_FORM_READ_KIND.refused;
      readonly messages: Readonly<Partial<Record<ContactField, string>>>;
    }
  | { readonly kind: typeof VAULT_FORM_READ_KIND.ready; readonly contact: ContactDetails };

export function readContactForm(form: ContactForm, saved?: ContactDetails): ContactFormRead {
  const messages = Object.fromEntries(
    CONTACT_FIELDS.flatMap((field) => {
      const issue = contactFieldIssue(field, form[field]);
      return issue === undefined || issue === CONTACT_ISSUE.missing
        ? []
        : [[field, issueText(field, issue)]];
    })
  );
  if (Object.keys(messages).length > 0) return { kind: "refused", messages };
  const read = readContact(form);
  if (read.kind === AMOUNT_READ_KIND.refused) return { kind: "incomplete" };
  if (saved !== undefined && sameContact(read.contact, saved)) return { kind: "unchanged" };
  return { kind: "ready", contact: read.contact };
}

const sameContact = (a: ContactDetails, b: ContactDetails): boolean =>
  CONTACT_FIELDS.every((field) => (a[field] ?? "") === (b[field] ?? ""));

function issueText(
  field: ContactField,
  issue: Exclude<ContactIssue, typeof CONTACT_ISSUE.missing>
): string {
  switch (issue) {
    case CONTACT_ISSUE.notEmail:
      return "Use an email address, such as alex@example.com.";
    case CONTACT_ISSUE.notPhone:
      return "Use digits, spaces, +, -, ( and ) only.";
    case CONTACT_ISSUE.tooLong:
      return `${CONTACT_FIELD_LABEL[field]} is at most ${contactFieldLimit(field)} characters.`;
    case CONTACT_ISSUE.notOneLine:
      return `${CONTACT_FIELD_LABEL[field]} is one line.`;
  }
}

export const contactSub = (contact: ContactDetails): string | undefined =>
  [addressLine(contact), contact.email, contact.phone].find(
    (line) => line !== undefined && line.length > 0
  );
