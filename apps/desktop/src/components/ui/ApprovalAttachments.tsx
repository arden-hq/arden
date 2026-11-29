import type { ApprovalPresentation } from "@arden-hq/protocol/chat";
import { formatBytes } from "@arden-hq/std/count";
import { FileText, Link2 } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { ExternalLink } from "@/components/ui/ExternalLink";
import { RotateCcw, Trash2 } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";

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
      className="approval-attachments approval-document__payload max-h-[var(--approval-attachments-cap,10rem)] [--scroll-edge-end:var(--space-3)]"
      tabIndex={tabIndex}
      role="region"
      aria-label="Attachments"
    >
      <ul className="flex min-w-0 flex-wrap gap-1.5 my-0 p-0 list-none">
        {attachments.map((file, position) => {
          const removed = file.kind === "file" && omitted.includes(file.index);
          const link =
            file.kind === "link" &&
            URL.canParse(file.url) &&
            ["http:", "https:"].includes(new URL(file.url).protocol)
              ? file.url
              : undefined;
          return (
            <li className="inline-flex min-w-0 items-center gap-1" key={position}>
              <span className="grid grid-cols-[1rem_minmax(0,1fr)] items-center gap-x-2 max-w-[min(24rem,100%)] min-w-0 min-h-[var(--control-size-md)] rounded-inner bg-surface-soft py-1.5 px-2.5 text-ink-soft text-metadata font-normal leading-[var(--leading-metadata)] whitespace-normal">
                <span className="row-span-2 inline-flex shrink-0 text-muted [&_svg]:size-[var(--pill-icon)] [&_svg]:flex-none">
                  {file.kind === "file" ? (
                    <FileText aria-hidden size={ICON.SM} />
                  ) : (
                    <Link2 aria-hidden size={ICON.SM} />
                  )}
                </span>
                <span className="grid min-w-0 gap-0.5 [overflow-wrap:anywhere]">
                  {link ? (
                    <ExternalLink href={link} tabIndex={tabIndex}>
                      {file.name}
                    </ExternalLink>
                  ) : (
                    <span className={removed ? "line-through text-muted" : "text-ink"}>
                      {file.name}
                    </span>
                  )}
                  {file.kind === "file" && (
                    <span className="flex-none text-muted text-metadata tabular-nums">
                      {formatBytes(file.size)}
                    </span>
                  )}
                </span>
              </span>
              {file.kind === "file" && onOmit && (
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
