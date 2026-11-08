import type { ComponentProps, ReactElement } from "react";
import { InlineEditField } from "@/components/ui/InlineEditField";

export function EditableTitle({
  kind = "page",
  ...props
}: ComponentProps<typeof InlineEditField> & { kind?: "page" | "card" }): ReactElement {
  return (
    <span className="editable-title inline-edit-host" data-kind={kind}>
      <InlineEditField {...props} />
    </span>
  );
}
