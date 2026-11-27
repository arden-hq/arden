import type { ComponentProps, ReactElement } from "react";
import clsx from "clsx";
import { InlineEditField } from "@/components/ui/InlineEditField";

export function EditableTitle({
  kind = "page",
  ...props
}: ComponentProps<typeof InlineEditField> & { kind?: "page" | "card" }): ReactElement {
  return (
    <span
      className={clsx(
        "editable-title inline-edit-host [--inline-edit-start:var(--inline-edit-title-inset)] [--inline-edit-end:var(--inline-edit-title-inset)]",
        kind === "card"
          ? "flex-1 min-w-0 h-[calc(1lh+2px)] rounded-row [font:var(--type-chat-title)]"
          : "w-full h-[calc(var(--text-display-title)*var(--leading-display-title))] rounded-house [font:var(--type-display-title)] tracking-[var(--tracking-title)] max-[31rem]:text-[var(--text-section)]"
      )}
      data-kind={kind}
    >
      <InlineEditField {...props} />
    </span>
  );
}
