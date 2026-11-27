import type { ReactNode } from "react";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { SettledCard, SettledCardPart, SettledCardSection } from "@/components/ui/SettledCard";
import type { DoneAction } from "@/domain/approval/doneAction";
import { settledClock } from "@/lib/format/format";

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
    <SettledCard key={index} fresh={fresh} {...(recordKeys === undefined ? {} : { recordKeys })}>
      <SettledCardSection>
        <SettledCardPart kind="question">
          <p className="my-0 text-muted [font:var(--type-chat-detail)] [text-wrap:pretty] flex items-center h-[1lh] [&>svg]:me-2">
            {glyph}
            <InlineMarkup text={action.lead} />
            {action.at !== null && (
              <span className="ml-2 text-muted [font:var(--type-meta)] text-[length:var(--text-metadata)] tabular-nums whitespace-nowrap">
                {settledClock(action.at)}
              </span>
            )}
          </p>
        </SettledCardPart>
      </SettledCardSection>
    </SettledCard>
  ));
}
