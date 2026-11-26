import type { JSX } from "react";
import { frontmatterValueText, type FrontmatterValue } from "@/lib/markdown/frontmatter";
import { publicWebUrl } from "@arden-hq/std/url";
import { ProseLink } from "@/components/ui/Markdown";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { Button } from "@/components/ui/Button";
import { X } from "@/components/icons";
import { formatMessageTime } from "@/lib/format/format";
import { ICON } from "@/lib/theme/icons";
import "@/components/ui/property-value.css";
import { PUBLIC_WEB_URL_KIND } from "@/lib/protocolValues/std-url";

export function PropertyValue({
  value,
  links = true
}: {
  value: FrontmatterValue;
  links?: boolean;
}): JSX.Element {
  const raw = frontmatterValueText(value);
  const web = links && typeof value === "string" ? publicWebUrl(value) : undefined;
  if (web?.kind === PUBLIC_WEB_URL_KIND.ok) {
    return (
      <span className="property-value md typeset typeset-compact">
        <ProseLink href={raw} title={raw}>
          {raw}
        </ProseLink>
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
    <span className="property-value" title={raw}>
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
    <EdgeScroll className="property-value-list scroll-thin">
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
