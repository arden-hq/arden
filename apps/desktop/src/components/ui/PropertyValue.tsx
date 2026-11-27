import type { JSX } from "react";
import { frontmatterValueText, type FrontmatterValue } from "@/lib/markdown/frontmatter";
import { publicWebUrl } from "@arden-hq/std/url";
import { ProseLink } from "@/components/ui/Markdown";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { Button } from "@/components/ui/Button";
import { X } from "@/components/icons";
import { formatMessageTime } from "@/lib/format/format";
import { ICON } from "@/lib/theme/icons";

export function PropertyValue({
  value,
  links = true
}: {
  value: FrontmatterValue;
  links?: boolean;
}): JSX.Element {
  const raw = frontmatterValueText(value);
  const web = links && typeof value === "string" ? publicWebUrl(value) : undefined;
  if (web?.kind === "ok") {
    return (
      <span className="min-w-0 max-w-full whitespace-normal [overflow-wrap:anywhere] [&>.md.typeset]:[font:inherit]! [&>.md.typeset]:[line-height:inherit]!">
        <span className="md typeset typeset-compact">
          <ProseLink href={raw} title={raw}>
            {raw}
          </ProseLink>
        </span>
      </span>
    );
  }
  const [start, end] = raw.split(" to ");
  const interval =
    start !== undefined &&
    end !== undefined &&
    /^\d{4}-\d{2}-\d{2}T/.test(start) &&
    /^\d{4}-\d{2}-\d{2}T/.test(end) &&
    Number.isFinite(Date.parse(start)) &&
    Number.isFinite(Date.parse(end));
  return (
    <span className="min-w-0 max-w-full whitespace-normal [overflow-wrap:anywhere]" title={raw}>
      {interval
        ? `${formatMessageTime(Date.parse(start))} – ${formatMessageTime(Date.parse(end))}`
        : raw}
    </span>
  );
}

export function PropertyValueList({
  values,
  onRemove
}: {
  values: FrontmatterValue[];
  onRemove?: ((index: number) => void) | undefined;
}): JSX.Element {
  return (
    <EdgeScroll className="max-h-56 overflow-auto scroll-thin [&_.md.typeset]:[font:inherit]! [&_.md.typeset]:[line-height:inherit]! [&_.md.typeset>ol]:my-0! [&_.arden-icon-button]:inline-grid! [&_.arden-icon-button]:align-middle [&_li>button]:ms-1">
      <div className="md typeset typeset-compact">
        <ol>
          {values.map((value, index) => (
            <li key={index}>
              <PropertyValue value={value} />
              {onRemove && (
                <Button
                  iconOnly
                  size="2xs"
                  aria-label={`Remove ${frontmatterValueText(value)}`}
                  onClick={() => onRemove(index)}
                >
                  <X size={ICON.XS} aria-hidden />
                </Button>
              )}
            </li>
          ))}
        </ol>
      </div>
    </EdgeScroll>
  );
}
