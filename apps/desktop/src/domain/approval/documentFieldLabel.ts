export const DOCUMENT_FIELD_LABEL = {
  from: "From",
  to: "To",
  cc: "Cc",
  subject: "Subject",
  message: "Message",
  account: "Account",
  event: "Event",
  title: "Title"
} as const;

export type DocumentFieldLabel = (typeof DOCUMENT_FIELD_LABEL)[keyof typeof DOCUMENT_FIELD_LABEL];
