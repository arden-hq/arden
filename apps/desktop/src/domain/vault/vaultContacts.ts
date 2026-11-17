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

/**
 * The pure parts of the Vault's contact details, for the Settings dialogs: what the fields
 * accept, what each says when it refuses, and what a row shows. The rules themselves live in
 * `@arden-hq/std/vault-contact`, which the main process checks again.
 */

/** The dialog's fields as typed: every field, blank when empty. */
export type ContactForm = Readonly<Record<ContactField, string>>;

/** The fields a dialog starts with: blank for a new item, the saved ones for an edit. */
export const contactForm = (saved?: ContactDetails): ContactForm =>
  Object.fromEntries(CONTACT_FIELDS.map((field) => [field, saved?.[field] ?? ""])) as Record<
    ContactField,
    string
  >;

export type ContactFormRead =
  | { readonly kind: "incomplete" }
  | { readonly kind: "unchanged" }
  | {
      readonly kind: "refused";
      /** Every refused field's message, so the dialog shows each one, not only the first. */
      readonly messages: Readonly<Partial<Record<ContactField, string>>>;
    }
  | { readonly kind: "ready"; readonly contact: ContactDetails };

/**
 * Ready once Name is filled and every other field reads. With `saved`, the same fields as the
 * saved item are "unchanged", so the edit dialog's Save stays off until something changes.
 */
export function readContactForm(form: ContactForm, saved?: ContactDetails): ContactFormRead {
  const messages = Object.fromEntries(
    CONTACT_FIELDS.flatMap((field) => {
      const issue = contactFieldIssue(field, form[field]);
      return issue === undefined || issue === "missing" ? [] : [[field, issueText(field, issue)]];
    })
  );
  if (Object.keys(messages).length > 0) return { kind: "refused", messages };
  const read = readContact(form);
  if (read.kind === "refused") return { kind: "incomplete" };
  if (saved !== undefined && sameContact(read.contact, saved)) return { kind: "unchanged" };
  return { kind: "ready", contact: read.contact };
}

const sameContact = (a: ContactDetails, b: ContactDetails): boolean =>
  CONTACT_FIELDS.every((field) => (a[field] ?? "") === (b[field] ?? ""));

function issueText(field: ContactField, issue: Exclude<ContactIssue, "missing">): string {
  switch (issue) {
    case "not_email":
      return "Use an email address, such as alex@example.com.";
    case "not_phone":
      return "Use digits, spaces, +, -, ( and ) only.";
    case "too_long":
      return `${CONTACT_FIELD_LABEL[field]} is at most ${contactFieldLimit(field)} characters.`;
    case "not_one_line":
      return `${CONTACT_FIELD_LABEL[field]} is one line.`;
  }
}

/** The line under an item's name: its address ending with the country, else its email or phone. */
export const contactSub = (contact: ContactDetails): string | undefined =>
  [addressLine(contact), contact.email, contact.phone].find(
    (line) => line !== undefined && line.length > 0
  );
