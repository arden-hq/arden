import type { ArdenIcon } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import type { ReportSentenceModel } from "@/domain/chat/reportPresentation";

export function ReportSentence({
  Glyph,
  name,
  verb,
  why
}: ReportSentenceModel & { Glyph: ArdenIcon }): React.JSX.Element {
  return (
    <span className="report-sentence">
      <span className="report-sentence__icon">
        <Glyph size={ICON.SM} aria-hidden />
      </span>
      <b className="report-sentence__name">{name}</b>{" "}
      <span className="report-sentence__outcome">{why === null ? verb : `${verb}:`}</span>
      {why !== null && <span className="report-sentence__why">{why}</span>}
    </span>
  );
}
