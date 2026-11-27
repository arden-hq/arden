import type { ReactElement, ReactNode } from "react";
import clsx from "clsx";
import { PressTarget } from "@/components/ui/PressTarget";

type EventTone = "danger";

export function EventLine({
  lead,
  name,
  verb,
  detail,
  tone,
  title,
  expanded,
  messageId,
  onPress
}: {
  lead: ReactNode;
  name: string;
  verb: string;
  detail: string | null;
  tone?: EventTone | undefined;
  title: string;
  expanded: boolean;
  messageId: string;
  onPress: () => void;
}): ReactElement {
  return (
    <PressTarget
      onPress={onPress}
      data-id={messageId}
      data-tone={tone}
      className='group/event-line block w-fit max-w-full my-0 ms-0 me-auto py-[calc((var(--control-size-sm)-1lh)/2)] ps-0 pe-2.5 rounded-pill text-muted [font:var(--type-trail)] whitespace-nowrap overflow-hidden text-ellipsis cursor-default transition-colors duration-[var(--motion-snap)] ease-[var(--smooth-out)] focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)] data-[tone="danger"]:text-bad'
      aria-haspopup="dialog"
      aria-expanded={expanded}
      title={title}
    >
      <span className="inline-flex items-center max-w-full align-top gap-1 @max-2xs/report-block:grid @max-2xs/report-block:grid-cols-[var(--trail-gutter)_minmax(0,1fr)] @max-2xs/report-block:gap-x-[var(--trail-gap)] @max-2xs/report-block:gap-y-0">
        <span className="inline-grid place-items-center w-[var(--trail-gutter)] h-[var(--trail-gutter)] flex-none [&>svg]:w-[var(--trail-glyph)] [&>svg]:h-[var(--trail-glyph)] @max-2xs/report-block:self-start @max-2xs/report-block:mt-[calc((1lh-var(--trail-gutter))/2)]">
          {lead}
        </span>
        <b
          className={clsx(
            'truncate min-w-0 font-medium group-hover/event-line:text-ink group-data-[tone="danger"]/event-line:text-bad',
            detail !== null ? "shrink-0 max-w-[min(36ch,50%)]" : "max-w-[36ch]"
          )}
        >
          {name}
        </b>{" "}
        <span className="flex-none @max-2xs/report-block:col-start-2">
          {detail === null ? verb : `${verb}:`}
        </span>
        {detail !== null && (
          <span className="truncate min-w-0 @max-2xs/report-block:col-start-2">{detail}</span>
        )}
      </span>
    </PressTarget>
  );
}
