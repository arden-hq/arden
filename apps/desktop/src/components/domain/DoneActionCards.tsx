import { useId, useState, type MouseEvent, type ReactNode } from "react";
import clsx from "clsx";
import { Calendar, ChevronDown, DollarSign, Globe, Mail, TimeSchedule } from "@/components/icons";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { SettledCard, SettledCardPart, SettledCardSection } from "@/components/ui/SettledCard";
import { DONE_TOOL, type DoneAction, type DoneTool } from "@/domain/approval/doneAction";
import { settledClock } from "@/lib/format/format";
import { ICON } from "@/lib/theme/icons";

export interface DoneActionReview {
  readonly context: ReactNode;
  readonly standing: string | undefined;
}

const TOOL_GLYPH: Record<DoneTool, typeof Mail | undefined> = {
  [DONE_TOOL.mail]: Mail,
  [DONE_TOOL.calendar]: Calendar,
  [DONE_TOOL.payment]: DollarSign,
  [DONE_TOOL.site]: Globe,
  [DONE_TOOL.automation]: TimeSchedule,
  [DONE_TOOL.other]: undefined
};

function toolGlyph(tool: DoneTool): ReactNode {
  const Glyph = TOOL_GLYPH[tool];
  return Glyph === undefined ? undefined : <Glyph size={ICON.SM} aria-hidden />;
}

function receiptState(expandable: boolean, open: boolean): string | undefined {
  if (!expandable) return undefined;
  return open ? "open" : "closed";
}

export function DoneActionCards({
  actions,
  glyph,
  fresh = false,
  recordKeys
}: {
  actions: readonly DoneAction[];
  glyph?: ReactNode;
  fresh?: boolean;
  recordKeys?: readonly string[];
}): React.JSX.Element[] {
  return actions.map((action, index) => (
    <DoneActionCard
      key={index}
      action={action}
      glyph={glyph}
      fresh={fresh}
      recordKeys={recordKeys}
      review={undefined}
    />
  ));
}

export function DoneActionCard({
  action,
  glyph,
  fresh,
  recordKeys,
  review
}: {
  action: DoneAction;
  glyph?: ReactNode;
  fresh: boolean;
  recordKeys?: readonly string[] | undefined;
  review: DoneActionReview | undefined;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const contextId = useId();
  const shownGlyph = glyph ?? toolGlyph(action.tool);
  const expandable = review !== undefined;
  const toggle = (event: MouseEvent<HTMLDivElement>) => {
    if (!expandable || !(event.target instanceof Element) || event.target.closest("a, button"))
      return;
    setOpen(!open);
  };
  return (
    <SettledCard
      fresh={fresh}
      {...(recordKeys === undefined ? {} : { recordKeys })}
      attributes={{ "data-receipt": receiptState(expandable, open) }}
    >
      <SettledCardSection>
        <SettledCardPart kind="question">
          <div
            className={clsx(
              "flex w-full min-w-0 items-center h-[1lh] text-muted type-chat-detail",
              expandable && "cursor-default"
            )}
            onClick={toggle}
          >
            {shownGlyph !== undefined && (
              <span className="grid place-items-center size-[var(--trail-gutter)] flex-none me-2 [&>svg]:size-[var(--trail-glyph)]">
                {shownGlyph}
              </span>
            )}
            <span className={clsx("min-w-0 truncate", action.running && "dp-running-text")}>
              <InlineMarkup text={action.lead} />
            </span>
            {action.at !== null && !action.running && (
              <span className="ml-2 flex-none text-muted type-meta text-[length:var(--text-metadata)] tabular-nums whitespace-nowrap">
                {settledClock(action.at)}
              </span>
            )}
            {expandable && (
              <button
                type="button"
                aria-expanded={open}
                aria-controls={contextId}
                aria-label={open ? "Hide details" : "Show details"}
                onClick={() => setOpen(!open)}
                className="ml-1.5 grid flex-none place-items-center size-[var(--trail-gutter)] p-0 text-muted rounded-row hover:text-ink focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)]"
              >
                <ChevronDown
                  size={ICON.XS}
                  aria-hidden
                  className={clsx(
                    "transition-transform duration-[var(--motion-snap)] ease-[var(--smooth-out)]",
                    open && "rotate-180"
                  )}
                />
              </button>
            )}
          </div>
        </SettledCardPart>
        {expandable && open && (
          <SettledCardPart kind="note">
            <div
              id={contextId}
              className={clsx(
                "pt-1 [--approval-document-inset:0px] [&_.scroll-frame]:max-h-none",
                shownGlyph !== undefined && "ps-[calc(var(--trail-gutter)+var(--space-2))]"
              )}
              data-receipt-context=""
            >
              {review.context}
              {review.standing !== undefined && (
                <p className="my-0 pt-1 text-muted type-meta" data-receipt-standing="">
                  {review.standing}
                </p>
              )}
            </div>
          </SettledCardPart>
        )}
      </SettledCardSection>
    </SettledCard>
  );
}
