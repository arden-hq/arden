import { useMemo } from "react";
import type { SpaceDetail } from "@/api/spaces";
import { SpaceMark } from "@/components/domain/SpaceMark";
import { AlertCircle, Clock } from "@/components/icons";
import { PanelRow, PanelRows } from "@/components/ui/PanelRows";
import { Card, Section } from "@/components/layout/Layout";
import { spaceFacts, type SpaceFactMark, SPACE_FACT_MARK } from "@/domain/space/spaceActions";
import { ICON } from "@/lib/theme/icons";

export function SpaceMemory({ detail }: { detail: SpaceDetail }): React.JSX.Element | null {
  const facts = useMemo(() => spaceFacts(detail), [detail]);
  if (facts.length === 0) return null;
  return (
    <Section label="Memory">
      <Card kind="rows">
        <PanelRows
          full
          rows={facts.map((fact) => (
            <li key={fact.label}>
              <PanelRow
                wrap
                tone={fact.tone ?? undefined}
                lead={<FactMark mark={fact.mark} />}
                label={fact.label}
                detail={fact.body}
                meta={fact.value}
              />
            </li>
          ))}
        />
      </Card>
    </Section>
  );
}

function FactMark({ mark }: { mark: SpaceFactMark }) {
  switch (mark) {
    case SPACE_FACT_MARK.working:
      return <SpaceMark state="working" size={ICON.SM} />;
    case SPACE_FACT_MARK.failed:
      return <AlertCircle size={ICON.SM} aria-hidden />;
    case SPACE_FACT_MARK.scheduled:
      return <Clock size={ICON.SM} aria-hidden />;
  }
}
