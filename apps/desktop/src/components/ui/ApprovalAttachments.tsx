import type { ApprovalPresentation } from "@arden-hq/protocol/chat";
import { formatBytes } from "@arden-hq/std/count";
import { FileText, Link2 } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { ExternalLink } from "@/components/ui/ExternalLink";
import { RotateCcw, Trash2 } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import "@/components/ui/approval-document.css";
import { APPROVAL_ATTACHMENT_KIND } from "@/lib/protocolValues/chat";

export function ApprovalAttachments({
  attachments,
  omitted = [],
  onOmit,
  tabIndex = 0
}: {
  attachments: NonNullable<ApprovalPresentation["attachments"]>;
  omitted?: ReadonlyArray<number> | undefined;
  onOmit?: ((indices: number[]) => void) | undefined;
  tabIndex?: number | undefined;
}): React.JSX.Element | null {
  if (attachments.length === 0) return null;
  return (
    <EdgeScroll
      className="approval-attachments approval-document__payload"
      tabIndex={tabIndex}
      role="region"
      aria-label="Attachments"
    >
      <ul className="approval-document__attachments">
        {attachments.map((file, position) => {
          const removed =
            file.kind === APPROVAL_ATTACHMENT_KIND.file && omitted.includes(file.index);
          const link =
            file.kind === APPROVAL_ATTACHMENT_KIND.link &&
            URL.canParse(file.url) &&
            ["http:", "https:"].includes(new URL(file.url).protocol)
              ? file.url
              : undefined;
          return (
            <li className="approval-document__attachment" key={position}>
              <Badge
                className="approval-document__file"
                size="lg"
                shape="rounded"
                wrap
                icon={
                  file.kind === APPROVAL_ATTACHMENT_KIND.file ? (
                    <FileText aria-hidden size={ICON.SM} />
                  ) : (
                    <Link2 aria-hidden size={ICON.SM} />
                  )
                }
              >
                <span className="approval-document__file-copy">
                  {link ? (
                    <ExternalLink href={link} tabIndex={tabIndex}>
                      {file.name}
                    </ExternalLink>
                  ) : (
                    <span className={removed ? "line-through text-muted" : "text-ink"}>
                      {file.name}
                    </span>
                  )}
                  {file.kind === APPROVAL_ATTACHMENT_KIND.file && (
                    <span className="approval-document__attachment-size">
                      {formatBytes(file.size)}
                    </span>
                  )}
                </span>
              </Badge>
              {file.kind === APPROVAL_ATTACHMENT_KIND.file && onOmit && (
                <Button
                  iconOnly
                  size="xs"
                  leadingIcon={removed ? RotateCcw : Trash2}
                  tabIndex={tabIndex}
                  aria-label={`${removed ? "Restore" : "Remove"} attachment ${file.name}`}
                  onClick={() =>
                    onOmit(
                      removed
                        ? omitted.filter((index) => index !== file.index)
                        : [...omitted, file.index]
                    )
                  }
                />
              )}
            </li>
          );
        })}
      </ul>
    </EdgeScroll>
  );
}
