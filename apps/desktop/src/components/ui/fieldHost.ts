export function fieldHostAttributes({ editing }: { editing: boolean }): {
  className: string;
  "data-editing": string | undefined;
} {
  return { className: "arden-field-host", "data-editing": editing ? "" : undefined };
}
