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
          <p className="ask-fold__question ask-fold__question--inline">
            {glyph}
            <InlineMarkup text={action.lead} />
            {action.at !== null && (
              <span className="ask-fold__time">{settledClock(action.at)}</span>
            )}
          </p>
        </SettledCardPart>
      </SettledCardSection>
    </SettledCard>
  ));
}
